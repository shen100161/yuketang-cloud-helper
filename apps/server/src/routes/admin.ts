import { randomBytes } from 'node:crypto';
import { GenerateRedeemCodesSchema } from '@ykt/shared';
import { desc, eq, sql } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { lessonEvents, redeemCodes, systemSettings, users, yktAccounts } from '../db/schema.js';
import { sha256Hex } from '../security/crypto.js';
import {
  createAuthGuards,
  getRegistrationPolicy,
  type AppContext,
  type RegistrationPolicy,
} from './helpers.js';

function generateReadableCode(): string {
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  const bytes = randomBytes(16);
  let raw = '';
  for (let i = 0; i < 16; i += 1) {
    raw += alphabet[bytes[i]! % alphabet.length];
  }
  return `YKT-${raw.slice(0, 4)}-${raw.slice(4, 8)}-${raw.slice(8, 12)}-${raw.slice(12, 16)}`;
}

export function registerAdminRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { requireAdmin } = createAuthGuards(ctx);

  app.get('/api/admin/overview', { preHandler: requireAdmin }, async () => {
    const [userCountRes, accCountRes, eventCountRes, policy] = await Promise.all([
      ctx.db.select({ count: sql<number>`count(*)::int` }).from(users),
      ctx.db.select({ count: sql<number>`count(*)::int` }).from(yktAccounts),
      ctx.db.select({ count: sql<number>`count(*)::int` }).from(lessonEvents),
      getRegistrationPolicy(ctx.db),
    ]);

    return {
      totalUsers: userCountRes[0]?.count ?? 0,
      totalYktAccounts: accCountRes[0]?.count ?? 0,
      totalEvents: eventCountRes[0]?.count ?? 0,
      monitor: ctx.monitor.getGlobalMetrics(),
      policy,
    };
  });

  app.get('/api/admin/users', { preHandler: requireAdmin }, async () => {
    const rows = await ctx.db.select().from(users).orderBy(desc(users.createdAt)).limit(200);
    return {
      users: rows.map((u) => ({
        id: u.id,
        email: u.email,
        role: u.role,
        status: u.status,
        membershipExpiresAt: u.membershipExpiresAt?.toISOString() ?? null,
        maxYktAccounts: u.maxYktAccounts,
        maxConcurrentLessons: u.maxConcurrentLessons,
        createdAt: u.createdAt.toISOString(),
      })),
    };
  });

  app.patch('/api/admin/users/:id', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = z
      .object({
        status: z.enum(['ACTIVE', 'DISABLED']).optional(),
        addDays: z.number().int().min(-3650).max(3650).optional(),
        maxYktAccounts: z.number().int().min(1).max(50).optional(),
        maxConcurrentLessons: z.number().int().min(1).max(20).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '参数格式无效' });

    const existingRows = await ctx.db.select().from(users).where(eq(users.id, id)).limit(1);
    const existing = existingRows[0];
    if (!existing) return reply.code(404).send({ error: '用户不存在' });

    let nextExpires = existing.membershipExpiresAt;
    if (parsed.data.addDays !== undefined && parsed.data.addDays !== 0) {
      const nowMs = Date.now();
      const baseMs =
        existing.membershipExpiresAt && existing.membershipExpiresAt.getTime() > nowMs
          ? existing.membershipExpiresAt.getTime()
          : nowMs;
      nextExpires = new Date(baseMs + parsed.data.addDays * 24 * 3600 * 1000);
    }

    await ctx.db
      .update(users)
      .set({
        ...(parsed.data.status ? { status: parsed.data.status } : {}),
        ...(parsed.data.addDays !== undefined ? { membershipExpiresAt: nextExpires } : {}),
        ...(parsed.data.maxYktAccounts !== undefined ? { maxYktAccounts: parsed.data.maxYktAccounts } : {}),
        ...(parsed.data.maxConcurrentLessons !== undefined
          ? { maxConcurrentLessons: parsed.data.maxConcurrentLessons }
          : {}),
        updatedAt: new Date(),
      })
      .where(eq(users.id, id));

    if (parsed.data.status === 'DISABLED') {
      const accs = await ctx.db
        .select({ id: yktAccounts.id })
        .from(yktAccounts)
        .where(eq(yktAccounts.userId, id));
      for (const acc of accs) {
        await ctx.monitor.stopAccountMonitoring(acc.id);
      }
    }

    return { ok: true };
  });

  app.get('/api/admin/redeem-codes', { preHandler: requireAdmin }, async () => {
    const rows = await ctx.db.select().from(redeemCodes).orderBy(desc(redeemCodes.createdAt)).limit(200);
    return { codes: rows };
  });

  app.post('/api/admin/redeem-codes/generate', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = GenerateRedeemCodesSchema.safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '卡密生成参数无效' });

    const { type, count, days, extraSlots, batchNote, expiresInDays } = parsed.data;
    if (type === 'DURATION' && days <= 0) {
      return reply.code(400).send({ error: '天数卡必须设置大于 0 的天数' });
    }
    if (type === 'SLOT' && extraSlots <= 0) {
      return reply.code(400).send({ error: '槽位卡必须设置大于 0 的增加槽位数' });
    }
    if (type === 'BUNDLE' && days <= 0 && extraSlots <= 0) {
      return reply.code(400).send({ error: '组合卡至少需要设置天数或槽位' });
    }

    const expiresAt = expiresInDays ? new Date(Date.now() + expiresInDays * 24 * 3600 * 1000) : null;
    const plainCodes: string[] = [];

    for (let i = 0; i < count; i += 1) {
      const plain = generateReadableCode();
      plainCodes.push(plain);
      await ctx.db.insert(redeemCodes).values({
        codeHash: sha256Hex(plain),
        codePrefix: plain.slice(0, 11),
        type,
        days,
        extraSlots,
        batchNote,
        status: 'UNUSED',
        expiresAt,
      });
    }

    return reply.code(201).send({
      count: plainCodes.length,
      plainCodes, // 仅创建瞬间返回明文，数据库仅存哈希
    });
  });

  app.post('/api/admin/redeem-codes/:id/revoke', { preHandler: requireAdmin }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const updated = await ctx.db
      .update(redeemCodes)
      .set({ status: 'REVOKED' })
      .where(eq(redeemCodes.id, id))
      .returning({ id: redeemCodes.id });
    if (!updated[0]) return reply.code(404).send({ error: '卡密不存在' });
    return { ok: true };
  });

  app.put('/api/admin/policy', { preHandler: requireAdmin }, async (req, reply) => {
    const parsed = z
      .object({
        allowRegister: z.boolean(),
        requireInviteCode: z.boolean(),
        inviteCodes: z.array(z.string().trim().min(1).max(64)).max(200),
        announcement: z.string().max(1000),
        minPollIntervalSec: z.number().int().min(15).max(120),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '系统策略格式无效' });

    const value: RegistrationPolicy = parsed.data;
    const existing = await ctx.db
      .select({ key: systemSettings.key })
      .from(systemSettings)
      .where(eq(systemSettings.key, 'registration_policy'))
      .limit(1);

    if (existing[0]) {
      await ctx.db
        .update(systemSettings)
        .set({ valueJson: value as unknown as Record<string, unknown>, updatedAt: new Date() })
        .where(eq(systemSettings.key, 'registration_policy'));
    } else {
      await ctx.db.insert(systemSettings).values({
        key: 'registration_policy',
        valueJson: value as unknown as Record<string, unknown>,
      });
    }

    return { ok: true, policy: value };
  });
}
