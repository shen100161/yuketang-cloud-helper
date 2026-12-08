import type { FastifyReply, FastifyRequest } from 'fastify';
import { eq } from 'drizzle-orm';
import type { AiSolver } from '../ai/client.js';
import type { EventBus } from '../bus/event-bus.js';
import type { AppConfig } from '../config.js';
import type { AppDb } from '../db/index.js';
import { systemSettings, users } from '../db/schema.js';
import type { CloudMonitorManager } from '../engine/monitor-manager.js';
import type { NotificationDispatcher } from '../engine/notifier.js';
import type { SecretBox } from '../security/crypto.js';
import type { JwtService } from '../security/jwt.js';
import type { YuketangHttpClient } from '../yuketang/client.js';
import type { QrLoginManager } from '../yuketang/qr-login.js';

export interface AppContext {
  config: AppConfig;
  db: AppDb;
  secretBox: SecretBox;
  jwt: JwtService;
  eventBus: EventBus;
  yktClient: YuketangHttpClient;
  qrLoginManager: QrLoginManager;
  aiSolver: AiSolver;
  notifier: NotificationDispatcher;
  monitor: CloudMonitorManager;
}

export interface AuthedUser {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  status: 'ACTIVE' | 'DISABLED';
  membershipExpiresAt: Date | null;
  maxYktAccounts: number;
  maxConcurrentLessons: number;
}

declare module 'fastify' {
  interface FastifyRequest {
    authUser?: AuthedUser;
  }
}

export function createAuthGuards(ctx: AppContext) {
  const requireAuth = async (req: FastifyRequest, reply: FastifyReply) => {
    const authHeader = req.headers.authorization ?? '';
    const token = authHeader.startsWith('Bearer ') ? authHeader.slice(7).trim() : '';
    if (!token) {
      return reply.code(401).send({ error: '请先登录' });
    }
    try {
      const payload = await ctx.jwt.verify(token, 'access');
      const rows = await ctx.db
        .select()
        .from(users)
        .where(eq(users.id, payload.sub))
        .limit(1);
      const user = rows[0];
      if (!user || user.status !== 'ACTIVE') {
        return reply.code(401).send({ error: '账号不可用或已被停用' });
      }
      req.authUser = {
        id: user.id,
        email: user.email,
        role: user.role,
        status: user.status,
        membershipExpiresAt: user.membershipExpiresAt,
        maxYktAccounts: user.maxYktAccounts,
        maxConcurrentLessons: user.maxConcurrentLessons,
      };
    } catch {
      return reply.code(401).send({ error: '登录已过期，请重新登录' });
    }
  };

  const requireAdmin = async (req: FastifyRequest, reply: FastifyReply) => {
    await requireAuth(req, reply);
    if (reply.sent) return;
    if (req.authUser?.role !== 'ADMIN') {
      return reply.code(403).send({ error: '仅管理员可访问' });
    }
  };

  return { requireAuth, requireAdmin };
}

export interface RegistrationPolicy {
  allowRegister: boolean;
  requireInviteCode: boolean;
  inviteCodes: string[];
  announcement: string;
  minPollIntervalSec: number;
}

export const DEFAULT_REG_POLICY: RegistrationPolicy = {
  allowRegister: true,
  requireInviteCode: false,
  inviteCodes: [],
  announcement: '',
  minPollIntervalSec: 20,
};

export async function getRegistrationPolicy(db: AppDb): Promise<RegistrationPolicy> {
  const rows = await db
    .select()
    .from(systemSettings)
    .where(eq(systemSettings.key, 'registration_policy'))
    .limit(1);
  if (!rows[0]) return DEFAULT_REG_POLICY;
  return { ...DEFAULT_REG_POLICY, ...(rows[0].valueJson as Partial<RegistrationPolicy>) };
}

export function isMembershipActive(user: Pick<AuthedUser, 'role' | 'membershipExpiresAt'>): boolean {
  if (user.role === 'ADMIN') return true;
  return user.membershipExpiresAt !== null && user.membershipExpiresAt.getTime() > Date.now();
}
