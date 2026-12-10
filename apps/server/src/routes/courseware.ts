import type { YktDomainHost } from '@ykt/shared';
import { and, desc, eq } from 'drizzle-orm';
import type { FastifyInstance } from 'fastify';
import { z } from 'zod';
import { coursewareArchives, yktAccounts, yktCourses } from '../db/schema.js';
import { buildCoursewarePdfBytes, fetchCourseHistoryCoursewares } from '../yuketang/courseware.js';
import { YktSessionExpiredError } from '../yuketang/types.js';
import { createAuthGuards, type AppContext } from './helpers.js';

function sanitizeFileName(name: string): string {
  return name.replace(/[\\/:*?"<>|\r\n]+/g, '_').trim().slice(0, 80) || 'yuketang-courseware';
}

export function registerCoursewareRoutes(app: FastifyInstance, ctx: AppContext): void {
  const { requireAuth } = createAuthGuards(ctx);

  app.get('/api/coursewares', { preHandler: requireAuth }, async (req) => {
    const rows = await ctx.db
      .select()
      .from(coursewareArchives)
      .where(eq(coursewareArchives.userId, req.authUser!.id))
      .orderBy(desc(coursewareArchives.updatedAt))
      .limit(120);

    return {
      items: rows.map((r) => ({
        id: r.id,
        yktAccountId: r.yktAccountId,
        classroomId: r.classroomId,
        courseName: r.courseName,
        sourceType: r.sourceType,
        sourceId: r.sourceId,
        title: r.title,
        slideCount: r.slideCount,
        problemCount: r.problemCount,
        previewCover: r.slidesJson[0]?.cover ?? '',
        slides: r.slidesJson,
        capturedAt: r.capturedAt.toISOString(),
        updatedAt: r.updatedAt.toISOString(),
      })),
    };
  });

  app.post('/api/coursewares/sync', { preHandler: requireAuth }, async (req, reply) => {
    const parsed = z
      .object({
        yktAccountId: z.string().trim().optional(),
        classroomId: z.string().trim().optional(),
      })
      .safeParse(req.body ?? {});
    if (!parsed.success) {
      return reply.code(400).send({ error: '同步参数无效' });
    }

    const accounts = await ctx.db
      .select()
      .from(yktAccounts)
      .where(
        parsed.data.yktAccountId
          ? and(
              eq(yktAccounts.userId, req.authUser!.id),
              eq(yktAccounts.id, parsed.data.yktAccountId),
            )
          : and(eq(yktAccounts.userId, req.authUser!.id), eq(yktAccounts.sessionStatus, 'VALID')),
      );

    let syncedCount = 0;
    let skippedRestricted = 0;

    for (const acc of accounts) {
      if (acc.sessionStatus !== 'VALID') continue;
      let sessionId: string;
      try {
        sessionId = ctx.secretBox.decrypt(acc.sessionEncrypted);
      } catch {
        continue;
      }

      const courses = await ctx.db
        .select()
        .from(yktCourses)
        .where(
          parsed.data.classroomId
            ? and(
                eq(yktCourses.yktAccountId, acc.id),
                eq(yktCourses.classroomId, parsed.data.classroomId),
              )
            : and(eq(yktCourses.yktAccountId, acc.id), eq(yktCourses.selected, true)),
        );

      for (const course of courses) {
        try {
          const res = await fetchCourseHistoryCoursewares(
            ctx.yktClient,
            acc.domain as YktDomainHost,
            sessionId,
            {
              classroomId: course.classroomId,
              courseName: course.courseName,
              classroomName: course.classroomName,
              teacherName: course.teacherName,
            },
          );
          skippedRestricted += res.skippedRestricted;
          for (const item of res.items) {
            const problemCount = item.slides.filter((s) => s.hasProblem).length;
            await ctx.db
              .insert(coursewareArchives)
              .values({
                userId: req.authUser!.id,
                yktAccountId: acc.id,
                classroomId: item.classroomId,
                courseName: item.courseName,
                sourceType: item.sourceType,
                sourceId: item.sourceId,
                title: item.title,
                slideCount: item.slides.length,
                problemCount,
                slidesJson: item.slides,
                capturedAt: item.capturedAt,
                updatedAt: new Date(),
              })
              .onConflictDoUpdate({
                target: [
                  coursewareArchives.yktAccountId,
                  coursewareArchives.sourceType,
                  coursewareArchives.sourceId,
                ],
                set: {
                  title: item.title,
                  slideCount: item.slides.length,
                  problemCount,
                  slidesJson: item.slides,
                  updatedAt: new Date(),
                },
              });
            syncedCount += 1;
          }
        } catch (err) {
          if (err instanceof YktSessionExpiredError) {
            await ctx.db
              .update(yktAccounts)
              .set({
                sessionStatus: 'EXPIRED',
                lastError: '同步历史课件时检测到登录失效',
                updatedAt: new Date(),
              })
              .where(eq(yktAccounts.id, acc.id));
            break;
          }
        }
      }
    }

    return { ok: true, syncedCount, skippedRestricted };
  });

  app.get('/api/coursewares/:id/export.pdf', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const filter = String((req.query as Record<string, unknown>)?.filter ?? 'all');

    const rows = await ctx.db
      .select()
      .from(coursewareArchives)
      .where(and(eq(coursewareArchives.id, id), eq(coursewareArchives.userId, req.authUser!.id)))
      .limit(1);

    const item = rows[0];
    if (!item) {
      return reply.code(404).send({ error: '课件存档不存在' });
    }

    let slides = item.slidesJson;
    if (filter === 'slides') {
      slides = slides.filter((s) => !s.hasProblem);
    } else if (filter === 'problems') {
      slides = slides.filter((s) => s.hasProblem);
    }

    try {
      const { pdfBytes, exportedPages } = await buildCoursewarePdfBytes(slides);
      const suffix = filter === 'slides' ? '-纯讲义' : filter === 'problems' ? '-随堂题集' : '';
      const fileName = `${sanitizeFileName(item.title)}${suffix}-${exportedPages}页.pdf`;

      return reply
        .header('Content-Type', 'application/pdf')
        .header(
          'Content-Disposition',
          `attachment; filename="courseware.pdf"; filename*=UTF-8''${encodeURIComponent(fileName)}`,
        )
        .header('Cache-Control', 'no-store')
        .send(Buffer.from(pdfBytes));
    } catch (err) {
      return reply.code(502).send({
        error: err instanceof Error ? err.message : 'PDF 生成失败',
      });
    }
  });

  app.delete('/api/coursewares/:id', { preHandler: requireAuth }, async (req, reply) => {
    const { id } = req.params as { id: string };
    const deleted = await ctx.db
      .delete(coursewareArchives)
      .where(and(eq(coursewareArchives.id, id), eq(coursewareArchives.userId, req.authUser!.id)))
      .returning({ id: coursewareArchives.id });
    if (!deleted[0]) return reply.code(404).send({ error: '课件存档不存在' });
    return { ok: true };
  });
}
