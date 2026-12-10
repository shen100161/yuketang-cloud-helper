import { CourseRuleSchema, parseDynamicQrCheckInUrl, YktDomainSchema, type YktDomainHost } from '@ykt/shared';
import { and, asc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { yktAccounts, yktCourses } from '../db/schema.js';
import { YktSessionExpiredError, type YktUserProfile } from '../yuketang/types.js';
import { createAuthGuards, getRegistrationPolicy, type AppContext } from './helpers.js';

export async function bindOrUpdateYktAccount(
  ctx: AppContext,
  userId: string,
  maxSlots: number,
  profile: YktUserProfile,
): Promise<{ id: string; isNew: boolean }> {
  const existing = await ctx.db
    .select()
    .from(yktAccounts)
    .where(
      and(
        eq(yktAccounts.userId, userId),
        eq(yktAccounts.domain, profile.domain),
        eq(yktAccounts.yktUserId, profile.yktUserId),
      ),
    )
    .limit(1);

  const encryptedSession = ctx.secretBox.encrypt(profile.sessionId);

  if (existing[0]) {
    await ctx.db
      .update(yktAccounts)
      .set({
        displayName: profile.displayName,
        sessionEncrypted: encryptedSession,
        sessionStatus: 'VALID',
        lastError: '',
        updatedAt: new Date(),
      })
      .where(eq(yktAccounts.id, existing[0].id));
    return { id: existing[0].id, isNew: false };
  }

  const allUserAccounts = await ctx.db
    .select({ id: yktAccounts.id })
    .from(yktAccounts)
    .where(eq(yktAccounts.userId, userId));

  if (allUserAccounts.length >= maxSlots) {
    throw new Error(`已达到雨课堂账号槽位上限（最多 ${maxSlots} 个），请使用卡密扩展槽位或移除旧账号`);
  }

  const inserted = await ctx.db
    .insert(yktAccounts)
    .values({
      userId,
      domain: profile.domain,
      yktUserId: profile.yktUserId,
      displayName: profile.displayName,
      sessionEncrypted: encryptedSession,
      sessionStatus: 'VALID',
      monitorEnabled: true,
      pollIntervalSec: 30,
    })
    .returning({ id: yktAccounts.id });

  return { id: inserted[0]!.id, isNew: true };
}

export function registerYktRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { requireAuth } = createAuthGuards(ctx);

  app.get('/api/ykt/accounts', { preHandler: requireAuth }, async (req) => {
    const rows = await ctx.db
      .select()
      .from(yktAccounts)
      .where(eq(yktAccounts.userId, req.authUser!.id))
      .orderBy(asc(yktAccounts.createdAt));

    return {
      accounts: rows.map((r) => ({
        id: r.id,
        domain: r.domain,
        yktUserId: r.yktUserId,
        displayName: r.displayName,
        sessionStatus: r.sessionStatus,
        monitorEnabled: r.monitorEnabled,
        pollIntervalSec: r.pollIntervalSec,
        lastPollAt: r.lastPollAt?.toISOString() ?? null,
        lastError: r.lastError,
      })),
    };
  });

  app.post('/api/ykt/qr-login/start', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = z.object({ domain: YktDomainSchema }).safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '请选择支持的雨课堂站点' });
    }
    const task = ctx.qrLoginManager.start(req.authUser!.id, parsed.data.domain);
    return task;
  });

  app.get('/api/ykt/qr-login/:taskId', { preHandler: requireAuth }, async (req, reply) => {
    const { taskId } = req.params as { taskId: string };
    const task = ctx.qrLoginManager.get(req.authUser!.id, taskId);
    if (!task) return reply.code(404).send({ error: '扫码任务不存在或已清理' });
    return task;
  });

  app.delete('/api/ykt/qr-login/:taskId', { preHandler: requireAuth }, async (req) => {
    const { taskId } = req.params as { taskId: string };
    const ok = ctx.qrLoginManager.cancel(req.authUser!.id, taskId);
    return { ok };
  });

  // 备用：手动导入 sessionid Cookie 绑定账号
  app.post('/api/ykt/accounts/import-session', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = z
      .object({
        domain: YktDomainSchema,
        sessionId: z.string().trim().min(8).max(512),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '请填写有效的站点与 sessionid' });
    }
    try {
      const profile = await ctx.yktClient.fetchUserProfile(parsed.data.domain, parsed.data.sessionId);
      const bound = await bindOrUpdateYktAccount(
        ctx,
        req.authUser!.id,
        req.authUser!.maxYktAccounts,
        profile,
      );
      return {
        id: bound.id,
        displayName: profile.displayName,
        domain: profile.domain,
        yktUserId: profile.yktUserId,
      };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : '导入会话失败，请检查 sessionid 是否有效',
      });
    }
  });

  app.patch('/api/ykt/accounts/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = z
      .object({
        monitorEnabled: z.boolean().optional(),
        pollIntervalSec: z.number().int().min(15).max(300).optional(),
      })
      .safeParse(req.body);
    if (!parsed.success) {
      return reply.code(400).send({ error: '参数格式错误' });
    }

    const policy = await getRegistrationPolicy(ctx.db);
    const minPoll = Math.max(ctx.config.minPollIntervalSec, policy.minPollIntervalSec);
    const nextPoll =
      parsed.data.pollIntervalSec !== undefined
        ? Math.max(minPoll, parsed.data.pollIntervalSec)
        : undefined;

    const updated = await ctx.db
      .update(yktAccounts)
      .set({
        ...(parsed.data.monitorEnabled !== undefined ? { monitorEnabled: parsed.data.monitorEnabled } : {}),
        ...(nextPoll !== undefined ? { pollIntervalSec: nextPoll } : {}),
        updatedAt: new Date(),
      })
      .where(and(eq(yktAccounts.id, id), eq(yktAccounts.userId, req.authUser!.id)))
      .returning();

    if (!updated[0]) return reply.code(404).send({ error: '雨课堂账号不存在' });
    if (parsed.data.monitorEnabled === false) {
      await ctx.monitor.stopAccountMonitoring(id);
    }
    return { ok: true, monitorEnabled: updated[0].monitorEnabled, pollIntervalSec: updated[0].pollIntervalSec };
  });

  app.delete('/api/ykt/accounts/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    await ctx.monitor.stopAccountMonitoring(id);
    const deleted = await ctx.db
      .delete(yktAccounts)
      .where(and(eq(yktAccounts.id, id), eq(yktAccounts.userId, req.authUser!.id)))
      .returning({ id: yktAccounts.id });
    if (!deleted[0]) return reply.code(404).send({ error: '雨课堂账号不存在' });
    return { ok: true };
  });

  app.get('/api/ykt/accounts/:id/courses', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const acc = await ctx.db
      .select({ id: yktAccounts.id })
      .from(yktAccounts)
      .where(and(eq(yktAccounts.id, id), eq(yktAccounts.userId, req.authUser!.id)))
      .limit(1);
    if (!acc[0]) return reply.code(404).send({ error: '雨课堂账号不存在' });

    const courses = await ctx.db
      .select()
      .from(yktCourses)
      .where(eq(yktCourses.yktAccountId, id))
      .orderBy(asc(yktCourses.courseName));
    return { courses };
  });

  app.post('/api/ykt/accounts/:id/courses/sync', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const accRows = await ctx.db
      .select()
      .from(yktAccounts)
      .where(and(eq(yktAccounts.id, id), eq(yktAccounts.userId, req.authUser!.id)))
      .limit(1);
    const acc = accRows[0];
    if (!acc) return reply.code(404).send({ error: '雨课堂账号不存在' });

    try {
      const sessionId = ctx.secretBox.decrypt(acc.sessionEncrypted);
      const list = await ctx.yktClient.fetchCourses(acc.domain as z.infer<typeof YktDomainSchema>, sessionId);
      for (const item of list) {
        const existing = await ctx.db
          .select({ id: yktCourses.id })
          .from(yktCourses)
          .where(and(eq(yktCourses.yktAccountId, acc.id), eq(yktCourses.classroomId, item.classroomId)))
          .limit(1);

        if (existing[0]) {
          await ctx.db
            .update(yktCourses)
            .set({
              courseName: item.courseName,
              classroomName: item.classroomName,
              teacherName: item.teacherName,
              updatedAt: new Date(),
            })
            .where(eq(yktCourses.id, existing[0].id));
        } else {
          await ctx.db.insert(yktCourses).values({
            yktAccountId: acc.id,
            classroomId: item.classroomId,
            courseName: item.courseName,
            classroomName: item.classroomName,
            teacherName: item.teacherName,
            selected: true,
          });
        }
      }
      const courses = await ctx.db
        .select()
        .from(yktCourses)
        .where(eq(yktCourses.yktAccountId, acc.id))
        .orderBy(asc(yktCourses.courseName));
      return { courses };
    } catch (err) {
      return reply.code(400).send({
        error: err instanceof Error ? err.message : '同步课程列表失败',
      });
    }
  });

  app.put('/api/ykt/accounts/:id/courses/selection', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const parsed = z.object({ selectedClassroomIds: z.array(z.string()) }).safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '请选择有效的课程列表' });

    const acc = await ctx.db
      .select({ id: yktAccounts.id })
      .from(yktAccounts)
      .where(and(eq(yktAccounts.id, id), eq(yktAccounts.userId, req.authUser!.id)))
      .limit(1);
    if (!acc[0]) return reply.code(404).send({ error: '雨课堂账号不存在' });

    const selectedSet = new Set(parsed.data.selectedClassroomIds);
    const existing = await ctx.db.select().from(yktCourses).where(eq(yktCourses.yktAccountId, id));
    for (const c of existing) {
      const next = selectedSet.has(c.classroomId);
      if (c.selected !== next) {
        await ctx.db
          .update(yktCourses)
          .set({ selected: next, updatedAt: new Date() })
          .where(eq(yktCourses.id, c.id));
      }
    }
    return { ok: true, selectedCount: selectedSet.size };
  });

  app.put('/api/ykt/courses/:courseId/rule', { preHandler: requireAuth }, async (req, reply) => {
    const { courseId } = req.params as { courseId: string };
    const parsed = z
      .object({
        ruleOverride: CourseRuleSchema.partial().nullable(),
      })
      .safeParse(req.body);
    if (!parsed.success) return reply.code(400).send({ error: '课程规则格式无效' });

    const rows = await ctx.db
      .select({ course: yktCourses, account: yktAccounts })
      .from(yktCourses)
      .innerJoin(yktAccounts, eq(yktCourses.yktAccountId, yktAccounts.id))
      .where(and(eq(yktCourses.id, courseId), eq(yktAccounts.userId, req.authUser!.id)))
      .limit(1);
    if (!rows[0]) return reply.code(404).send({ error: '课程不存在' });

    await ctx.db
      .update(yktCourses)
      .set({ ruleOverrideJson: parsed.data.ruleOverride, updatedAt: new Date() })
      .where(eq(yktCourses.id, courseId));

    return { ok: true };
  });

  app.post('/api/ykt/dynamic-qr-checkin', { preHandler: requireAuth }, async (req, reply) => {
    const parsedBody = z
      .object({
        qrUrl: z.string().trim().min(10).max(2048),
        yktAccountId: z.string().trim().optional(),
      })
      .safeParse(req.body);
    if (!parsedBody.success) {
      return reply.code(400).send({ error: '请提供有效的动态二维码链接' });
    }

    const parsedUrl = parseDynamicQrCheckInUrl(parsedBody.data.qrUrl);
    if (!parsedUrl.ok) {
      return reply.code(400).send({ error: parsedUrl.error });
    }

    const accounts = await ctx.db
      .select()
      .from(yktAccounts)
      .where(eq(yktAccounts.userId, req.authUser!.id))
      .orderBy(asc(yktAccounts.createdAt));

    const targetAccount = parsedBody.data.yktAccountId
      ? accounts.find((a) => a.id === parsedBody.data.yktAccountId)
      : accounts.find((a) => a.domain === parsedUrl.value.domain && a.sessionStatus === 'VALID') ??
        accounts.find((a) => a.domain === parsedUrl.value.domain);

    if (!targetAccount) {
      return reply.code(404).send({
        error: `未找到对应站点（${parsedUrl.value.domain}）的雨课堂账号，请先在「课程」页绑定该站点账号`,
      });
    }
    if (targetAccount.domain !== parsedUrl.value.domain) {
      return reply.code(400).send({
        error: `二维码站点（${parsedUrl.value.domain}）与所选账号站点（${targetAccount.domain}）不一致`,
      });
    }
    if (targetAccount.sessionStatus !== 'VALID') {
      return reply.code(400).send({ error: '该雨课堂账号登录已失效，请先重新扫码绑定账号' });
    }

    let sessionId: string;
    try {
      sessionId = ctx.secretBox.decrypt(targetAccount.sessionEncrypted);
    } catch {
      return reply.code(500).send({ error: '雨课堂会话凭据解密失败，请重新绑定账号' });
    }

    try {
      const result = await ctx.yktClient.submitDynamicQrCheckIn(
        parsedUrl.value.domain as YktDomainHost,
        sessionId,
        parsedUrl.value.pathAndQuery,
      );
      if (result.ok) {
        void ctx.monitor.triggerAccountPollNow(req.authUser!.id, targetAccount.id);
      }
      return {
        ...result,
        accountId: targetAccount.id,
        accountName: targetAccount.displayName,
        domain: targetAccount.domain,
      };
    } catch (err) {
      if (err instanceof YktSessionExpiredError) {
        await ctx.db
          .update(yktAccounts)
          .set({ sessionStatus: 'EXPIRED', lastError: '动态扫码时检测到雨课堂登录失效', updatedAt: new Date() })
          .where(eq(yktAccounts.id, targetAccount.id));
        return reply.code(401).send({ error: '雨课堂登录已失效，请重新扫码绑定账号' });
      }
      return reply.code(502).send({
        error: err instanceof Error ? err.message : '提交动态二维码签到请求失败',
      });
    }
  });

  app.post('/api/ykt/retry-lessons', { preHandler: requireAuth }, async (req) => {
    const parsedBody = z
      .object({
        yktAccountId: z.string().trim().optional(),
      })
      .safeParse(req.body ?? {});
    const yktAccountId = parsedBody.success ? parsedBody.data.yktAccountId : undefined;
    const res = await ctx.monitor.triggerAccountPollNow(req.authUser!.id, yktAccountId);
    return { ok: true, ...res };
  });
}
