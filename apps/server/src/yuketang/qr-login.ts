import { randomUUID } from 'node:crypto';
import type { YktDomainHost } from '@ykt/shared';
import WebSocket from 'ws';
import type { YuketangHttpClient } from './client.js';
import type { YktUserProfile } from './types.js';

export type QrLoginStage =
  | 'CONNECTING'
  | 'WAITING_SCAN'
  | 'VERIFYING'
  | 'SUCCESS'
  | 'FAILED'
  | 'EXPIRED'
  | 'CANCELLED';

export interface QrLoginTaskView {
  taskId: string;
  domain: YktDomainHost;
  stage: QrLoginStage;
  qrImageDataUrl: string | null;
  message: string;
  accountSummary?: {
    yktUserId: string;
    displayName: string;
  };
  expiresAt: string;
}

interface QrLoginTaskInternal {
  taskId: string;
  userId: string;
  domain: YktDomainHost;
  stage: QrLoginStage;
  qrImageDataUrl: string | null;
  message: string;
  profile?: YktUserProfile;
  expiresAtMs: number;
  ws?: WebSocket;
  timeoutTimer?: NodeJS.Timeout;
  cleanupTimer?: NodeJS.Timeout;
}

const MAX_WAIT_MS = 5 * 60 * 1000; // 单张二维码最长保持 5 分钟，不自动换码
const QR_IMAGE_MAX_BYTES = 2 * 1024 * 1024;

export class QrLoginManager {
  private readonly tasks = new Map<string, QrLoginTaskInternal>();

  constructor(
    private readonly yktClient: YuketangHttpClient,
    private readonly onSuccessBind: (userId: string, profile: YktUserProfile) => Promise<void>,
  ) {}

  start(userId: string, domain: YktDomainHost): QrLoginTaskView {
    // 取消该用户之前未完成的登录任务，避免孤儿连接
    for (const existing of this.tasks.values()) {
      if (existing.userId === userId && ['CONNECTING', 'WAITING_SCAN'].includes(existing.stage)) {
        this.cancel(userId, existing.taskId);
      }
    }

    const taskId = randomUUID();
    const task: QrLoginTaskInternal = {
      taskId,
      userId,
      domain,
      stage: 'CONNECTING',
      qrImageDataUrl: null,
      message: '正在连接雨课堂扫码服务...',
      expiresAtMs: Date.now() + MAX_WAIT_MS,
    };
    this.tasks.set(taskId, task);

    const ws = new WebSocket(this.yktClient.resolveWsUrl(domain, '/wsapp/'), {
      headers: {
        Referer: `https://${domain}/`,
        'xt-agent': 'web',
      },
      handshakeTimeout: 15_000,
    });
    task.ws = ws;

    let exchanging = false;

    task.timeoutTimer = setTimeout(() => {
      if (task.stage === 'CONNECTING' || task.stage === 'WAITING_SCAN') {
        task.stage = 'EXPIRED';
        task.message = '二维码等待已满 5 分钟，请点击重新获取二维码';
        ws.close(1000, 'timeout');
        this.scheduleCleanup(taskId);
      }
    }, MAX_WAIT_MS);

    ws.on('open', () => {
      ws.send(
        JSON.stringify({
          op: 'requestlogin',
          role: 'web',
          version: 1.4,
          type: 'qrcode',
          from: 'web',
        }),
      );
    });

    ws.on('message', async (raw) => {
      let root: Record<string, unknown>;
      try {
        root = JSON.parse(typeof raw === 'string' ? raw : raw.toString('utf8')) as Record<string, unknown>;
      } catch {
        return;
      }

      const op = typeof root.op === 'string' ? root.op : '';
      if (op === 'requestlogin' && !exchanging) {
        const ticketUrl = typeof root.ticket === 'string' ? root.ticket.trim() : '';
        if (!ticketUrl || (!ticketUrl.startsWith('https://') && !ticketUrl.startsWith('http://127.0.0.1'))) {
          this.failTask(task, '未收到有效的二维码地址');
          return;
        }
        try {
          // 拉取二维码图片绝不携带任何已有账号会话 Cookie
          const imgRes = await fetch(ticketUrl, { signal: AbortSignal.timeout(12_000) });
          if (!imgRes.ok) throw new Error('下载二维码失败');
          const buf = Buffer.from(await imgRes.arrayBuffer());
          if (buf.length === 0 || buf.length > QR_IMAGE_MAX_BYTES) {
            throw new Error('二维码图片大小异常');
          }
          const mime = imgRes.headers.get('content-type')?.split(';')[0]?.trim() || 'image/png';
          if (!exchanging && task.stage !== 'CANCELLED') {
            task.qrImageDataUrl = `data:${mime};base64,${buf.toString('base64')}`;
            task.stage = 'WAITING_SCAN';
            task.message = '请使用微信扫一扫（或保存二维码到相册后在微信扫码确认）';
          }
        } catch {
          if (!exchanging) {
            this.failTask(task, '获取二维码图片失败，请重试');
          }
        }
      } else if (op === 'loginsuccess' && !exchanging) {
        exchanging = true;
        task.stage = 'VERIFYING';
        task.message = '已扫码，正在交换会话并验证账号...';

        const uid = root.UserID;
        const auth = typeof root.Auth === 'string' ? root.Auth.trim() : '';
        if ((typeof uid !== 'string' && typeof uid !== 'number') || !auth) {
          this.failTask(task, '扫码结果缺少验证信息，请重新获取二维码');
          return;
        }

        try {
          const sessionId = await this.yktClient.exchangeWebLogin(domain, uid, auth);
          // 只对只读账号校验重试最多 3 次，绝不重复消费一次性 Auth
          let profile: YktUserProfile | null = null;
          let lastErr: unknown;
          for (let attempt = 0; attempt < 3; attempt += 1) {
            try {
              profile = await this.yktClient.fetchUserProfile(domain, sessionId);
              break;
            } catch (err) {
              lastErr = err;
              if (attempt < 2) {
                await new Promise((r) => setTimeout(r, 800 * (attempt + 1)));
              }
            }
          }
          if (!profile) {
            throw lastErr instanceof Error ? lastErr : new Error('账号验证失败');
          }

          await this.onSuccessBind(userId, profile);
          task.profile = profile;
          task.stage = 'SUCCESS';
          task.message = `绑定成功：${profile.displayName}`;
          ws.close(1000, 'login_success');
          this.clearTimer(task);
          this.scheduleCleanup(taskId);
        } catch (err) {
          this.failTask(
            task,
            err instanceof Error ? err.message : '会话交换或账号保存失败，请重新扫码',
          );
        }
      }
    });

    ws.on('error', () => {
      if (!exchanging && (task.stage === 'CONNECTING' || task.stage === 'WAITING_SCAN')) {
        this.failTask(task, '扫码服务连接中断，请重新获取二维码');
      }
    });

    ws.on('close', () => {
      if (!exchanging && (task.stage === 'CONNECTING' || task.stage === 'WAITING_SCAN')) {
        task.stage = 'EXPIRED';
        task.message = '二维码连接已由服务端关闭，请重新获取二维码';
        this.clearTimer(task);
        this.scheduleCleanup(taskId);
      }
    });

    return this.toView(task);
  }

  get(userId: string, taskId: string): QrLoginTaskView | null {
    const task = this.tasks.get(taskId);
    if (!task || task.userId !== userId) return null;
    return this.toView(task);
  }

  cancel(userId: string, taskId: string): boolean {
    const task = this.tasks.get(taskId);
    if (!task || task.userId !== userId) return false;
    task.stage = 'CANCELLED';
    task.message = '已取消本次扫码登录';
    this.clearTimer(task);
    task.ws?.close(1000, 'cancelled');
    this.scheduleCleanup(taskId);
    return true;
  }

  closeAll(): void {
    for (const task of this.tasks.values()) {
      this.clearTimer(task);
      if (task.cleanupTimer) clearTimeout(task.cleanupTimer);
      task.ws?.terminate();
    }
    this.tasks.clear();
  }

  private failTask(task: QrLoginTaskInternal, message: string): void {
    task.stage = 'FAILED';
    task.message = message;
    this.clearTimer(task);
    task.ws?.close(1000, 'failed');
    this.scheduleCleanup(task.taskId);
  }

  private clearTimer(task: QrLoginTaskInternal): void {
    if (task.timeoutTimer) {
      clearTimeout(task.timeoutTimer);
      task.timeoutTimer = undefined;
    }
  }

  private scheduleCleanup(taskId: string): void {
    const task = this.tasks.get(taskId);
    if (!task) return;
    if (task.cleanupTimer) clearTimeout(task.cleanupTimer);
    task.cleanupTimer = setTimeout(() => {
      this.tasks.delete(taskId);
    }, 60_000);
  }

  private toView(task: QrLoginTaskInternal): QrLoginTaskView {
    return {
      taskId: task.taskId,
      domain: task.domain,
      stage: task.stage,
      qrImageDataUrl: task.qrImageDataUrl,
      message: task.message,
      accountSummary: task.profile
        ? { yktUserId: task.profile.yktUserId, displayName: task.profile.displayName }
        : undefined,
      expiresAt: new Date(task.expiresAtMs).toISOString(),
    };
  }
}
