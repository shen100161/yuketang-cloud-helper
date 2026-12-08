import { ManualAnswerSubmitSchema } from '@ykt/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { homeworks, lessonEvents, pendingAnswers, yktAccounts } from '../db/schema.js';
import type { AnswerPayload } from '../yuketang/types.js';
import { createAuthGuards, isMembershipActive, type AppContext } from './helpers.js';

export function registerClassroomRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { requireAuth } = createAuthGuards(ctx);

  app.get('/api/overview', { preHandler: requireAuth }, async (req) => {
    const user = req.authUser!;
    const [accounts, pending, recentEvents, hwList] = await Promise.all([
      ctx.db.select().from(yktAccounts).where(eq(yktAccounts.userId, user.id)),
      ctx.db
        .select()
        .from(pendingAnswers)
        .where(and(eq(pendingAnswers.userId, user.id), eq(pendingAnswers.status, 'PENDING')))
        .orderBy(desc(pendingAnswers.createdAt))
        .limit(20),
      ctx.db
        .select()
        .from(lessonEvents)
        .where(eq(lessonEvents.userId, user.id))
        .orderBy(desc(lessonEvents.createdAt))
        .limit(15),
      ctx.db
        .select()
        .from(homeworks)
        .where(eq(homeworks.userId, user.id))
        .orderBy(desc(homeworks.updatedAt))
        .limit(10),
    ]);

    return {
      membership: {
        active: isMembershipActive(user),
        expiresAt: user.membershipExpiresAt?.toISOString() ?? null,
        maxYktAccounts: user.maxYktAccounts,
        usedYktAccounts: accounts.length,
        maxConcurrentLessons: user.maxConcurrentLessons,
      },
      activeLessons: ctx.monitor.getActiveLessonsForUser(user.id),
      pendingAnswers: pending,
      recentEvents,
      upcomingHomeworksCount: hwList.filter((h) => !h.deadlineAt || h.deadlineAt.getTime() > Date.now()).length,
    };
  });

  app.get('/api/events', { preHandler: requireAuth }, async (req) => {
    const limit = Math.min(200, Math.max(10, Number((req.query as { limit?: string }).limit ?? 50)));
    const rows = await ctx.db
      .select()
      .from(lessonEvents)
      .where(eq(lessonEvents.userId, req.authUser!.id))
      .orderBy(desc(lessonEvents.createdAt))
      .limit(limit);
    return { events: rows };
  });

  app.get('/api/pending-answers', { preHandler: requireAuth }, async (req) => {
    const rows = await ctx.db
      .select()
      .from(pendingAnswers)
      .where(and(eq(pendingAnswers.userId, req.authUser!.id), eq(pendingAnswers.status, 'PENDING')))
      .orderBy(desc(pendingAnswers.createdAt))
      .limit(30);
    return { items: rows };
  });

  app.post('/api/pending-answers/:id/submit', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const rows = await ctx.db
      .select()
      .from(pendingAnswers)
      .where(and(eq(pendingAnswers.id, id), eq(pendingAnswers.userId, req.authUser!.id)))
      .limit(1);
    const item = rows[0];
    if (!item) return reply.code(404).send({ error: '待确认题目不存在' });
    if (item.status !== 'PENDING') {
      return reply.code(400).send({ error: `该题目当前状态为 ${item.status}，无法重复提交` });
    }

    let override: AnswerPayload | undefined;
    if (req.body && Object.keys(req.body as object).length > 0) {
      const parsed = ManualAnswerSubmitSchema.safeParse(req.body);
      if (!parsed.success) return reply.code(400).send({ error: '提交答案格式无效' });
      if (parsed.data.choices && parsed.data.choices.length > 0) {
        override = { kind: 'choices', choices: parsed.data.choices };
      } else if (parsed.data.blanks && parsed.data.blanks.length > 0) {
        override = { kind: 'blanks', blanks: parsed.data.blanks };
      } else if (typeof parsed.data.text === 'string' && parsed.data.text.trim()) {
        override = { kind: 'text', text: parsed.data.text.trim() };
      }
    }

    const res = await ctx.monitor.confirmPendingAnswer(
      req.authUser!.id,
      item.yktAccountId,
      item.lessonId,
      item.problemId,
      override,
    );
    return res;
  });

  app.post('/api/pending-answers/:id/skip', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const rows = await ctx.db
      .select()
      .from(pendingAnswers)
      .where(and(eq(pendingAnswers.id, id), eq(pendingAnswers.userId, req.authUser!.id)))
      .limit(1);
    const item = rows[0];
    if (!item) return reply.code(404).send({ error: '待确认题目不存在' });

    await ctx.monitor.skipPendingAnswer(
      req.authUser!.id,
      item.yktAccountId,
      item.lessonId,
      item.problemId,
    );
    return { ok: true };
  });

  app.get('/api/homeworks', { preHandler: requireAuth }, async (req) => {
    const rows = await ctx.db
      .select()
      .from(homeworks)
      .where(eq(homeworks.userId, req.authUser!.id))
      .orderBy(desc(homeworks.updatedAt))
      .limit(100);
    return { homeworks: rows };
  });

  app.post('/api/homeworks/sync', { preHandler: requireAuth }, async (req) => {
    const accounts = await ctx.db
      .select()
      .from(yktAccounts)
      .where(and(eq(yktAccounts.userId, req.authUser!.id), eq(yktAccounts.sessionStatus, 'VALID')));

    let syncedCount = 0;
    let notifiedCount = 0;
    for (const acc of accounts) {
      const res = await ctx.monitor.syncHomeworksForAccount(acc);
      syncedCount += res.syncedCount;
      notifiedCount += res.notifiedCount;
    }
    return { ok: true, syncedCount, notifiedCount };
  });
}
