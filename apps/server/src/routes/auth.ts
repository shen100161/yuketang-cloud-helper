import {
  DEFAULT_COURSE_RULE,
  DEFAULT_NOTIFICATION_PREFS,
  LoginSchema,
  RedeemSubmitSchema,
  RegisterSchema,
} from '@ykt/shared';
import { and, eq, isNull, or, gt } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { redeemCodes, userSettings, users } from '../db/schema.js';
import { sha256Hex } from '../security/crypto.js';
import { hashPassword, verifyPassword } from '../security/password.js';
import {
  createAuthGuards,
  getRegistrationPolicy,
  isMembershipActive,
  type AppContext,
} from './helpers.js';

export function registerAuthRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { requireAuth } = createAuthGuards(ctx);

  app.get('/api/system/public', async () => {
    const policy = await getRegistrationPolicy(ctx.db);
    return {
      allowRegister: policy.allowRegister,
      requireInviteCode: policy.requireInviteCode,
      announcement: policy.announcement,
      vapidPublicKey: ctx.config.vapidPublicKey || null,
    };
  });

  app.post('/api/auth/register', async (req, reply) => {
    const parsed = RegisterSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '邮箱格式错误或密码少于 8 位' });
    }

    const policy = await getRegistrationPolicy(ctx.db);
    if (!policy.allowRegister) {
      return reply.code(403).send({ error: '当前暂未开放自主注册，请联系管理员' });
    }

    const email = parsed.data.email.toLowerCase();
    const inviteCode = parsed.data.inviteCode.trim();
    if (policy.requireInviteCode) {
      if (!inviteCode || !policy.inviteCodes.includes(inviteCode)) {
        return reply.code(403).send({ error: '邀请码无效，请向管理员获取有效邀请码' });
      }
    }

    const existing = await ctx.db.select({ id: users.id }).from(users).where(eq(users.email, email)).limit(1);
    if (existing[0]) {
      return reply.code(409).send({ error: '该邮箱已注册' });
    }

    const passwordHash = await hashPassword(parsed.data.password);
    // 新用户默认赠送 3 天体验期，方便先体验扫码与配置
    const trialExpiresAt = new Date(Date.now() + 3 * 24 * 3600 * 1000);
    const inserted = await ctx.db
      .insert(users)
      .values({
        email,
        passwordHash,
        role: 'USER',
        status: 'ACTIVE',
        membershipExpiresAt: trialExpiresAt,
        maxYktAccounts: 1,
        maxConcurrentLessons: 2,
      })
      .returning();

    const user = inserted[0]!;
    await ctx.db.insert(userSettings).values({
      userId: user.id,
      globalRuleJson: DEFAULT_COURSE_RULE,
      notificationPrefsJson: DEFAULT_NOTIFICATION_PREFS,
      pushChannelsEncrypted: '',
    });

    const [accessToken, refreshToken] = await Promise.all([
      ctx.jwt.signAccess({ id: user.id, email: user.email, role: user.role }),
      ctx.jwt.signRefresh({ id: user.id, email: user.email, role: user.role }),
    ]);

    return reply.code(201).send({
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        membershipExpiresAt: user.membershipExpiresAt?.toISOString() ?? null,
        membershipActive: isMembershipActive(user),
        maxYktAccounts: user.maxYktAccounts,
        maxConcurrentLessons: user.maxConcurrentLessons,
      },
    });
  });

  app.post('/api/auth/login', async (req, reply) => {
    const parsed = LoginSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '请输入正确的邮箱和密码' });
    }

    const email = parsed.data.email.toLowerCase();
    const rows = await ctx.db.select().from(users).where(eq(users.email, email)).limit(1);
    const user = rows[0];
    if (!user || !(await verifyPassword(parsed.data.password, user.passwordHash))) {
      return reply.code(401).send({ error: '邮箱或密码错误' });
    }
    if (user.status !== 'ACTIVE') {
      return reply.code(403).send({ error: '该账号已被管理员停用' });
    }

    const [accessToken, refreshToken] = await Promise.all([
      ctx.jwt.signAccess({ id: user.id, email: user.email, role: user.role }),
      ctx.jwt.signRefresh({ id: user.id, email: user.email, role: user.role }),
    ]);

    return {
      accessToken,
      refreshToken,
      user: {
        id: user.id,
        email: user.email,
        role: user.role,
        membershipExpiresAt: user.membershipExpiresAt?.toISOString() ?? null,
        membershipActive: isMembershipActive(user),
        maxYktAccounts: user.maxYktAccounts,
        maxConcurrentLessons: user.maxConcurrentLessons,
      },
    };
  });

  app.post('/api/auth/refresh', async (req, reply) => {
    const body = req.body as { refreshToken?: string } | null;
    if (!body?.refreshToken) {
      return reply.code(400).send({ error: '缺少刷新令牌' });
    }
    try {
      const payload = await ctx.jwt.verify(body.refreshToken, 'refresh');
      const rows = await ctx.db.select().from(users).where(eq(users.id, payload.sub)).limit(1);
      const user = rows[0];
      if (!user || user.status !== 'ACTIVE') {
        return reply.code(401).send({ error: '账号不可用' });
      }
      const [accessToken, refreshToken] = await Promise.all([
        ctx.jwt.signAccess({ id: user.id, email: user.email, role: user.role }),
        ctx.jwt.signRefresh({ id: user.id, email: user.email, role: user.role }),
      ]);
      return { accessToken, refreshToken };
    } catch {
      return reply.code(401).send({ error: '刷新令牌已过期，请重新登录' });
    }
  });

  app.get('/api/auth/me', { preHandler: requireAuth }, async (req) => {
    const u = req.authUser!;
    return {
      id: u.id,
      email: u.email,
      role: u.role,
      membershipExpiresAt: u.membershipExpiresAt?.toISOString() ?? null,
      membershipActive: isMembershipActive(u),
      maxYktAccounts: u.maxYktAccounts,
      maxConcurrentLessons: u.maxConcurrentLessons,
    };
  });

  app.post('/api/redeem', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = RedeemSubmitSchema.safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '请输入有效的卡密' });
    }

    const normalized = parsed.data.code.trim().toUpperCase();
    const codeHash = sha256Hex(normalized);
    const now = new Date();
    const userId = req.authUser!.id;

    // 事务内原子条件更新，杜绝并发重复核销
    const result = await ctx.db.transaction(async (tx) => {
      const claimed = await tx
        .update(redeemCodes)
        .set({
          status: 'USED',
          usedBy: userId,
          usedAt: now,
        })
        .where(
          and(
            eq(redeemCodes.codeHash, codeHash),
            eq(redeemCodes.status, 'UNUSED'),
            or(isNull(redeemCodes.expiresAt), gt(redeemCodes.expiresAt, now)),
          ),
        )
        .returning();

      const codeRow = claimed[0];
      if (!codeRow) {
        return null;
      }

      const currentRows = await tx.select().from(users).where(eq(users.id, userId)).limit(1);
      const current = currentRows[0]!;

      const baseMs =
        current.membershipExpiresAt && current.membershipExpiresAt.getTime() > now.getTime()
          ? current.membershipExpiresAt.getTime()
          : now.getTime();
      const nextExpiresAt =
        codeRow.days > 0
          ? new Date(baseMs + codeRow.days * 24 * 3600 * 1000)
          : current.membershipExpiresAt;
      const nextSlots = current.maxYktAccounts + codeRow.extraSlots;

      const updated = await tx
        .update(users)
        .set({
          membershipExpiresAt: nextExpiresAt,
          maxYktAccounts: nextSlots,
          updatedAt: now,
        })
        .where(eq(users.id, userId))
        .returning();

      return { codeRow, user: updated[0]! };
    });

    if (!result) {
      return reply.code(400).send({ error: '卡密无效、已被使用或已过期' });
    }

    return {
      ok: true,
      applied: {
        type: result.codeRow.type,
        daysAdded: result.codeRow.days,
        slotsAdded: result.codeRow.extraSlots,
      },
      membershipExpiresAt: result.user.membershipExpiresAt?.toISOString() ?? null,
      maxYktAccounts: result.user.maxYktAccounts,
    };
  });
}
