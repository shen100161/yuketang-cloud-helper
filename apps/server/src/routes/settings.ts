import {
  AiKeyCreateSchema,
  AiKeyUpdateSchema,
  CourseRuleSchema,
  DEFAULT_COURSE_RULE,
  DEFAULT_NOTIFICATION_PREFS,
  NotificationPrefsSchema,
  PushChannelsConfigSchema,
  type PushChannelsConfig,
} from '@ykt/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { pushSubscriptions, userAiKeys, userSettings } from '../db/schema.js';
import { maskSecret, sha256Hex } from '../security/crypto.js';
import { assertSafeExternalUrl } from '../security/ssrf.js';
import { createAuthGuards, type AppContext } from './helpers.js';

export function registerSettingsRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { requireAuth } = createAuthGuards(ctx);

  app.get('/api/settings', { preHandler: requireAuth }, async (req) => {
    const userId = req.authUser!.id;
    const rows = await ctx.db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
    const row = rows[0];

    let channelsMasked = {
      barkUrl: '',
      pushPlusToken: '',
      emailTo: '',
      webhookUrl: '',
      hasBark: false,
      hasPushPlus: false,
      hasWebhook: false,
    };

    if (row?.pushChannelsEncrypted) {
      try {
        const dec = PushChannelsConfigSchema.parse(
          JSON.parse(ctx.secretBox.decrypt(row.pushChannelsEncrypted)),
        );
        channelsMasked = {
          barkUrl: dec.barkUrl ? maskSecret(dec.barkUrl) : '',
          pushPlusToken: dec.pushPlusToken ? maskSecret(dec.pushPlusToken) : '',
          emailTo: dec.emailTo ?? '',
          webhookUrl: dec.webhookUrl ? maskSecret(dec.webhookUrl) : '',
          hasBark: Boolean(dec.barkUrl),
          hasPushPlus: Boolean(dec.pushPlusToken),
          hasWebhook: Boolean(dec.webhookUrl),
        };
      } catch {
        // ignore
      }
    }

    return {
      globalRule: row?.globalRuleJson ?? DEFAULT_COURSE_RULE,
      notificationPrefs: row?.notificationPrefsJson ?? DEFAULT_NOTIFICATION_PREFS,
      pushChannels: channelsMasked,
    };
  });

  app.put('/api/settings/rules', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = CourseRuleSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '规则参数校验失败' });
    }
    const userId = req.authUser!.id;
    const existing = await ctx.db.select({ userId: userSettings.userId }).from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
    if (existing[0]) {
      await ctx.db
        .update(userSettings)
        .set({ globalRuleJson: parsed.data, updatedAt: new Date() })
        .where(eq(userSettings.userId, userId));
    } else {
      await ctx.db.insert(userSettings).values({
        userId,
        globalRuleJson: parsed.data,
        notificationPrefsJson: DEFAULT_NOTIFICATION_PREFS,
        pushChannelsEncrypted: '',
      });
    }
    return { ok: true, globalRule: parsed.data };
  });

  app.put('/api/settings/notifications', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = z
      .object({
        notificationPrefs: NotificationPrefsSchema,
        pushChannels: PushChannelsConfigSchema.optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '推送配置格式无效' });
    }

    const userId = req.authUser!.id;
    const rows = await ctx.db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1);
    let currentChannels: PushChannelsConfig = PushChannelsConfigSchema.parse({});
    if (rows[0]?.pushChannelsEncrypted) {
      try {
        currentChannels = PushChannelsConfigSchema.parse(
          JSON.parse(ctx.secretBox.decrypt(rows[0].pushChannelsEncrypted)),
        );
      } catch {
        // ignore
      }
    }

    const incoming = parsed.data.pushChannels;
    const merged: PushChannelsConfig = incoming
      ? {
          barkUrl: incoming.barkUrl && !incoming.barkUrl.includes('****') ? incoming.barkUrl : incoming.barkUrl === '' ? '' : currentChannels.barkUrl,
          pushPlusToken:
            incoming.pushPlusToken && !incoming.pushPlusToken.includes('****')
              ? incoming.pushPlusToken
              : incoming.pushPlusToken === ''
                ? ''
                : currentChannels.pushPlusToken,
          emailTo: incoming.emailTo ?? currentChannels.emailTo,
          webhookUrl:
            incoming.webhookUrl && !incoming.webhookUrl.includes('****')
              ? incoming.webhookUrl
              : incoming.webhookUrl === ''
                ? ''
                : currentChannels.webhookUrl,
        }
      : currentChannels;

    // SSRF 防护校验
    try {
      if (merged.barkUrl) await assertSafeExternalUrl(merged.barkUrl);
      if (merged.webhookUrl) await assertSafeExternalUrl(merged.webhookUrl);
    } catch (err) {
      return reply.code(400).send({ error: err instanceof Error ? err.message : '推送地址不安全' });
    }

    const encrypted = ctx.secretBox.encrypt(JSON.stringify(merged));
    if (rows[0]) {
      await ctx.db
        .update(userSettings)
        .set({
          notificationPrefsJson: parsed.data.notificationPrefs,
          pushChannelsEncrypted: encrypted,
          updatedAt: new Date(),
        })
        .where(eq(userSettings.userId, userId));
    } else {
      await ctx.db.insert(userSettings).values({
        userId,
        globalRuleJson: DEFAULT_COURSE_RULE,
        notificationPrefsJson: parsed.data.notificationPrefs,
        pushChannelsEncrypted: encrypted,
      });
    }

    return { ok: true };
  });

  app.post('/api/settings/notifications/test', { preHandler: requireAuth }, async (req) => {
    return ctx.notifier.sendTest(req.authUser!.id);
  });

  app.post('/api/settings/web-push/subscribe', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = z
      .object({
        endpoint: z.string().url(),
        keys: z.object({ p256dh: z.string().min(1), auth: z.string().min(1) }),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '无效的 Web Push 订阅数据' });

    const userId = req.authUser!.id;
    const hash = sha256Hex(parsed.data.endpoint);
    const encrypted = ctx.secretBox.encrypt(JSON.stringify(parsed.data));

    const existing = await ctx.db
      .select({ id: pushSubscriptions.id })
      .from(pushSubscriptions)
      .where(and(eq(pushSubscriptions.userId, userId), eq(pushSubscriptions.endpointHash, hash)))
      .limit(1);

    if (existing[0]) {
      await ctx.db
        .update(pushSubscriptions)
        .set({ subscriptionEncrypted: encrypted, updatedAt: new Date() })
        .where(eq(pushSubscriptions.id, existing[0].id));
    } else {
      await ctx.db.insert(pushSubscriptions).values({
        userId,
        platform: 'WEB_PUSH',
        endpointHash: hash,
        subscriptionEncrypted: encrypted,
      });
    }
    return { ok: true };
  });

  // BYOK AI 密钥管理
  app.get('/api/ai-keys', { preHandler: requireAuth }, async (req) => {
    const rows = await ctx.db
      .select()
      .from(userAiKeys)
      .where(eq(userAiKeys.userId, req.authUser!.id))
      .orderBy(asc(userAiKeys.priority), asc(userAiKeys.createdAt));

    return {
      keys: rows.map((k) => ({
        id: k.id,
        name: k.name,
        provider: k.provider,
        baseUrl: k.baseUrl,
        model: k.model,
        apiKeyMasked: maskSecret(ctx.secretBox.decrypt(k.apiKeyEncrypted)),
        priority: k.priority,
        enabled: k.enabled,
      })),
    };
  });

  app.post('/api/ai-keys', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = AiKeyCreateSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: 'AI 密钥参数不完整' });

    if (parsed.data.baseUrl) {
      try {
        await assertSafeExternalUrl(parsed.data.baseUrl);
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : '自定义 API 地址无效' });
      }
    }

    const inserted = await ctx.db
      .insert(userAiKeys)
      .values({
        userId: req.authUser!.id,
        name: parsed.data.name,
        provider: parsed.data.provider,
        baseUrl: parsed.data.baseUrl,
        model: parsed.data.model,
        apiKeyEncrypted: ctx.secretBox.encrypt(parsed.data.apiKey),
        priority: parsed.data.priority,
        enabled: parsed.data.enabled,
      })
      .returning();

    const k = inserted[0]!;
    return reply.code(201).send({
      id: k.id,
      name: k.name,
      provider: k.provider,
      baseUrl: k.baseUrl,
      model: k.model,
      apiKeyMasked: maskSecret(parsed.data.apiKey),
      priority: k.priority,
      enabled: k.enabled,
    });
  });

  app.patch('/api/ai-keys/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = AiKeyUpdateSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '更新参数格式无效' });

    if (parsed.data.baseUrl) {
      try {
        await assertSafeExternalUrl(parsed.data.baseUrl);
      } catch (err) {
        return reply.code(400).send({ error: err instanceof Error ? err.message : '自定义 API 地址无效' });
      }
    }

    const updated = await ctx.db
      .update(userAiKeys)
      .set({
        ...(parsed.data.name !== undefined ? { name: parsed.data.name } : {}),
        ...(parsed.data.provider !== undefined ? { provider: parsed.data.provider } : {}),
        ...(parsed.data.baseUrl !== undefined ? { baseUrl: parsed.data.baseUrl } : {}),
        ...(parsed.data.model !== undefined ? { model: parsed.data.model } : {}),
        ...(parsed.data.apiKey !== undefined
          ? { apiKeyEncrypted: ctx.secretBox.encrypt(parsed.data.apiKey) }
          : {}),
        ...(parsed.data.priority !== undefined ? { priority: parsed.data.priority } : {}),
        ...(parsed.data.enabled !== undefined ? { enabled: parsed.data.enabled } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(userAiKeys.id, id), eq(userAiKeys.userId, req.authUser!.id)))
      .returning({ id: userAiKeys.id });

    if (!updated[0]) return reply.code(404).send({ error: 'AI 密钥不存在' });
    return { ok: true };
  });

  app.delete('/api/ai-keys/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const deleted = await ctx.db
      .delete(userAiKeys)
      .where(and(eq(userAiKeys.id, id), eq(userAiKeys.userId, req.authUser!.id)))
      .returning({ id: userAiKeys.id });
    if (!deleted[0]) return reply.code(404).send({ error: 'AI 密钥不存在' });
    return { ok: true };
  });

  app.post('/api/ai-keys/:id/test', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const rows = await ctx.db
      .select()
      .from(userAiKeys)
      .where(and(eq(userAiKeys.id, id), eq(userAiKeys.userId, req.authUser!.id)))
      .limit(1);
    const keyRow = rows[0];
    if (!keyRow) return reply.code(404).send({ error: 'AI 密钥不存在' });

    const result = await ctx.aiSolver.testKey({
      id: keyRow.id,
      name: keyRow.name,
      provider: keyRow.provider,
      baseUrl: keyRow.baseUrl,
      model: keyRow.model,
      apiKey: ctx.secretBox.decrypt(keyRow.apiKeyEncrypted),
    });
    return result;
  });
}
