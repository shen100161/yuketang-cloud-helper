import {
  DEFAULT_NOTIFICATION_PREFS,
  PushChannelsConfigSchema,
  type EventKind,
  type NotificationPrefs,
  type PushChannelsConfig,
} from '@ykt/shared';
import { eq } from 'drizzle-orm';
import nodemailer from 'nodemailer';
import webpush from 'web-push';
import type { EventBus } from '../bus/event-bus.js';
import type { AppConfig } from '../config.js';
import type { AppDb } from '../db/index.js';
import { pushSubscriptions, userSettings } from '../db/schema.js';
import type { SecretBox } from '../security/crypto.js';
import { assertSafeExternalUrl } from '../security/ssrf.js';

export interface DispatchNotificationInput {
  userId: string;
  kind: EventKind;
  title: string;
  body: string;
  url?: string;
  urgent?: boolean;
  extra?: Record<string, unknown>;
}

export class NotificationDispatcher {
  private readonly vapidReady: boolean;

  constructor(
    private readonly db: AppDb,
    private readonly secretBox: SecretBox,
    private readonly eventBus: EventBus,
    private readonly config: AppConfig,
  ) {
    if (config.vapidPublicKey && config.vapidPrivateKey) {
      webpush.setVapidDetails(config.vapidSubject, config.vapidPublicKey, config.vapidPrivateKey);
      this.vapidReady = true;
    } else {
      this.vapidReady = false;
    }
  }

  async dispatch(input: DispatchNotificationInput): Promise<void> {
    // 1. 始终向前端实时 WS 广播（确保在线打开的 App / PWA 立刻刷新）
    await this.eventBus.publish({
      userId: input.userId,
      type: 'LESSON_EVENT',
      data: {
        kind: input.kind,
        title: input.title,
        body: input.body,
        url: input.url ?? '/',
        urgent: Boolean(input.urgent),
        at: new Date().toISOString(),
        ...(input.extra ?? {}),
      },
    });

    const settingsRow = await this.db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, input.userId))
      .limit(1);

    const prefs: NotificationPrefs = settingsRow[0]?.notificationPrefsJson ?? DEFAULT_NOTIFICATION_PREFS;
    if (!input.urgent && !prefs.events.includes(input.kind)) {
      return;
    }

    let channels: PushChannelsConfig = PushChannelsConfigSchema.parse({});
    if (settingsRow[0]?.pushChannelsEncrypted) {
      try {
        channels = PushChannelsConfigSchema.parse(
          JSON.parse(this.secretBox.decrypt(settingsRow[0].pushChannelsEncrypted)),
        );
      } catch {
        // Ignore broken channel config
      }
    }

    const jobs: Array<Promise<unknown>> = [];

    if (prefs.webPush && this.vapidReady) {
      jobs.push(this.sendWebPush(input));
    }
    if (prefs.bark && channels.barkUrl) {
      jobs.push(this.sendBark(channels.barkUrl, input));
    }
    if (prefs.pushPlus && channels.pushPlusToken) {
      jobs.push(this.sendPushPlus(channels.pushPlusToken, input));
    }
    if (prefs.webhook && channels.webhookUrl) {
      jobs.push(this.sendWebhook(channels.webhookUrl, input));
    }
    if (prefs.email && channels.emailTo && this.config.smtpHost) {
      jobs.push(this.sendEmail(channels.emailTo, input));
    }

    await Promise.allSettled(jobs);
  }

  async sendTest(userId: string): Promise<{ channelsAttempted: string[] }> {
    const attempted: string[] = ['realtime_ws'];
    const settingsRow = await this.db
      .select()
      .from(userSettings)
      .where(eq(userSettings.userId, userId))
      .limit(1);

    const prefs: NotificationPrefs = settingsRow[0]?.notificationPrefsJson ?? DEFAULT_NOTIFICATION_PREFS;
    if (prefs.webPush && this.vapidReady) attempted.push('web_push');
    if (prefs.bark) attempted.push('bark');
    if (prefs.pushPlus) attempted.push('pushplus');
    if (prefs.webhook) attempted.push('webhook');
    if (prefs.email && this.config.smtpHost) attempted.push('email');

    await this.dispatch({
      userId,
      kind: 'SYSTEM',
      title: '雨课云助手测试提醒',
      body: '如果您收到此消息，说明通知通道已配置成功！',
      urgent: true,
    });
    return { channelsAttempted: attempted };
  }

  private async sendWebPush(input: DispatchNotificationInput): Promise<void> {
    const subs = await this.db
      .select()
      .from(pushSubscriptions)
      .where(eq(pushSubscriptions.userId, input.userId));

    const payload = JSON.stringify({
      title: input.title,
      body: input.body,
      url: input.url ?? '/',
      kind: input.kind,
      urgent: Boolean(input.urgent),
    });

    for (const sub of subs) {
      if (sub.platform !== 'WEB_PUSH') continue;
      try {
        const parsed = JSON.parse(this.secretBox.decrypt(sub.subscriptionEncrypted)) as webpush.PushSubscription;
        await webpush.sendNotification(parsed, payload, {
          TTL: input.urgent ? 120 : 600,
          urgency: input.urgent ? 'high' : 'normal',
        });
      } catch (err: unknown) {
        const statusCode = (err as { statusCode?: number })?.statusCode;
        if (statusCode === 404 || statusCode === 410) {
          await this.db.delete(pushSubscriptions).where(eq(pushSubscriptions.id, sub.id));
        }
      }
    }
  }

  private async sendBark(barkUrl: string, input: DispatchNotificationInput): Promise<void> {
    const base = (await assertSafeExternalUrl(barkUrl)).toString().replace(/\/+$/, '');
    const target = `${base}/${encodeURIComponent(input.title)}/${encodeURIComponent(input.body)}?group=YKT${input.urgent ? '&level=timeSensitive' : ''}`;
    await fetch(target, { method: 'GET', signal: AbortSignal.timeout(8_000) });
  }

  private async sendPushPlus(token: string, input: DispatchNotificationInput): Promise<void> {
    await fetch('https://www.pushplus.plus/send', {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        token,
        title: input.title,
        content: input.body,
        template: 'txt',
      }),
      signal: AbortSignal.timeout(8_000),
    });
  }

  private async sendWebhook(webhookUrl: string, input: DispatchNotificationInput): Promise<void> {
    const safeUrl = await assertSafeExternalUrl(webhookUrl);
    await fetch(safeUrl.toString(), {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        msg_type: 'text',
        content: { text: `【${input.title}】\n${input.body}` },
        title: input.title,
        text: input.body,
        kind: input.kind,
        urgent: Boolean(input.urgent),
      }),
      signal: AbortSignal.timeout(8_000),
    });
  }

  private async sendEmail(emailTo: string, input: DispatchNotificationInput): Promise<void> {
    const transporter = nodemailer.createTransport({
      host: this.config.smtpHost,
      port: this.config.smtpPort,
      secure: this.config.smtpPort === 465,
      auth: this.config.smtpUser
        ? { user: this.config.smtpUser, pass: this.config.smtpPass }
        : undefined,
    });
    await transporter.sendMail({
      from: this.config.smtpFrom || this.config.smtpUser,
      to: emailTo,
      subject: `[雨课云助手] ${input.title}`,
      text: input.body,
    });
  }
}
