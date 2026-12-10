import {
  assertYktDomain,
  DEFAULT_COURSE_RULE,
  type CourseRule,
  type EventKind,
  type YktDomainHost,
} from '@ykt/shared';
import { and, asc, eq, lt } from 'drizzle-orm';
import type { AiSolver, DecryptedAiKey } from '../ai/client.js';
import type { EventBus } from '../bus/event-bus.js';
import type { AppConfig } from '../config.js';
import type { AppDb } from '../db/index.js';
import {
  coursewareArchives,
  homeworks,
  lessonEvents,
  pendingAnswers,
  userAiKeys,
  userSettings,
  users,
  yktAccounts,
  yktCourses,
} from '../db/schema.js';
import type { SecretBox } from '../security/crypto.js';
import type { YuketangGateway } from '../yuketang/client.js';
import { computeHomeworkContentHash, fetchCourseHomeworks } from '../yuketang/homework.js';
import {
  YktLessonEntryError,
  YktSessionExpiredError,
  type AnswerPayload,
  type YktActiveLesson,
  type YktLessonAccess,
} from '../yuketang/types.js';
import { LessonAutomationEngine } from './lesson-automation.js';
import type { NotificationDispatcher } from './notifier.js';

interface ActiveLessonRunner {
  key: string; // `${yktAccountId}:${lessonId}`
  userId: string;
  yktAccountId: string;
  domain: YktDomainHost;
  lesson: YktActiveLesson;
  access: YktLessonAccess;
  connected: boolean;
  automation: LessonAutomationEngine;
  wsHandle?: { close: () => void };
  reconnectTimer?: NodeJS.Timeout;
  retryCount: number;
  stopped: boolean;
}

const BACKOFF_MS = [1_000, 2_000, 4_000, 8_000, 16_000, 30_000];

export class CloudMonitorManager {
  private readonly runners = new Map<string, ActiveLessonRunner>();
  private readonly entryCooldownUntil = new Map<string, number>();
  private readonly dynamicQrAlerted = new Set<string>();
  private pollTimer?: NodeJS.Timeout;
  private hwTimer?: NodeJS.Timeout;
  private cleanupTimer?: NodeJS.Timeout;
  private pollingInFlight = false;
  private hwSyncInFlight = false;

  constructor(
    private readonly db: AppDb,
    private readonly secretBox: SecretBox,
    private readonly gateway: YuketangGateway,
    private readonly aiSolver: AiSolver,
    private readonly notifier: NotificationDispatcher,
    private readonly eventBus: EventBus,
    private readonly config: AppConfig,
  ) {}

  start(): void {
    if (this.pollTimer) return;
    // 主调度循环每 5 秒检查到期需要轮询的账号（每个账号有自己的 pollIntervalSec + 随机抖动防齐射）
    this.pollTimer = setInterval(() => {
      void this.tickAccountPolling();
    }, 5_000);

    this.hwTimer = setInterval(() => {
      void this.syncAllActiveHomeworks();
    }, this.config.homeworkSyncIntervalSec * 1000);

    // 每日清理超过留存天数的历史事件
    this.cleanupTimer = setInterval(() => {
      void this.pruneOldEvents();
    }, 6 * 3600 * 1000);
  }

  stop(): void {
    if (this.pollTimer) clearInterval(this.pollTimer);
    if (this.hwTimer) clearInterval(this.hwTimer);
    if (this.cleanupTimer) clearInterval(this.cleanupTimer);
    this.pollTimer = undefined;
    this.hwTimer = undefined;
    this.cleanupTimer = undefined;

    for (const runner of this.runners.values()) {
      this.stopRunner(runner);
    }
    this.runners.clear();
  }

  getActiveLessonsForUser(userId: string): Array<{
    yktAccountId: string;
    domain: string;
    lessonId: string;
    classroomId: string;
    courseName: string;
    connected: boolean;
  }> {
    return Array.from(this.runners.values())
      .filter((r) => r.userId === userId && !r.stopped)
      .map((r) => ({
        yktAccountId: r.yktAccountId,
        domain: r.domain,
        lessonId: r.lesson.id,
        classroomId: r.lesson.classroomId,
        courseName: r.lesson.courseName,
        connected: r.connected,
      }));
  }

  getGlobalMetrics(): {
    activeLessonCount: number;
    connectedLessonCount: number;
    byDomain: Record<string, number>;
  } {
    const byDomain: Record<string, number> = {};
    let connected = 0;
    for (const r of this.runners.values()) {
      if (r.stopped) continue;
      if (r.connected) connected += 1;
      byDomain[r.domain] = (byDomain[r.domain] ?? 0) + 1;
    }
    return {
      activeLessonCount: this.runners.size,
      connectedLessonCount: connected,
      byDomain,
    };
  }

  async stopAccountMonitoring(yktAccountId: string): Promise<void> {
    for (const [key, runner] of this.runners.entries()) {
      if (runner.yktAccountId === yktAccountId) {
        this.stopRunner(runner);
        this.runners.delete(key);
      }
    }
  }

  async triggerAccountPollNow(userId: string, yktAccountId?: string): Promise<{ polledAccounts: number }> {
    const [userRows, accounts] = await Promise.all([
      this.db.select().from(users).where(eq(users.id, userId)).limit(1),
      this.db
        .select()
        .from(yktAccounts)
        .where(
          yktAccountId
            ? and(eq(yktAccounts.userId, userId), eq(yktAccounts.id, yktAccountId))
            : and(eq(yktAccounts.userId, userId), eq(yktAccounts.sessionStatus, 'VALID')),
        ),
    ]);

    const maxConcurrent = userRows[0]?.maxConcurrentLessons ?? 2;
    let polled = 0;
    for (const acc of accounts) {
      if (acc.sessionStatus !== 'VALID') continue;
      // 清除该账号所有课堂入课冷却与动态码去重标记，立刻重连
      for (const k of Array.from(this.entryCooldownUntil.keys())) {
        if (k.startsWith(`${acc.id}:`)) this.entryCooldownUntil.delete(k);
      }
      for (const k of Array.from(this.dynamicQrAlerted.values())) {
        if (k.startsWith(`${acc.id}:`)) this.dynamicQrAlerted.delete(k);
      }
      try {
        await this.pollSingleAccount(acc, maxConcurrent);
        polled += 1;
      } catch {
        // 单个账号失败不影响其它账号
      }
    }
    return { polledAccounts: polled };
  }

  async confirmPendingAnswer(
    userId: string,
    yktAccountId: string,
    lessonId: string,
    problemId: string,
    overrideAnswer?: AnswerPayload,
  ): Promise<{ ok: boolean; note: string }> {
    const runner = this.runners.get(`${yktAccountId}:${lessonId}`);
    if (!runner || runner.userId !== userId || runner.stopped) {
      return { ok: false, note: '该课堂监测连接已结束，请前往官方雨课堂核对' };
    }
    return runner.automation.confirmManualSubmission(problemId, overrideAnswer);
  }

  async skipPendingAnswer(
    userId: string,
    yktAccountId: string,
    lessonId: string,
    problemId: string,
  ): Promise<void> {
    const runner = this.runners.get(`${yktAccountId}:${lessonId}`);
    if (runner && runner.userId === userId && !runner.stopped) {
      await runner.automation.skipPending(problemId);
    } else {
      await this.db
        .update(pendingAnswers)
        .set({ status: 'SKIPPED', resultNote: '已由用户手动跳过', updatedAt: new Date() })
        .where(
          and(
            eq(pendingAnswers.userId, userId),
            eq(pendingAnswers.yktAccountId, yktAccountId),
            eq(pendingAnswers.lessonId, lessonId),
            eq(pendingAnswers.problemId, problemId),
          ),
        );
    }
  }

  async tickAccountPolling(): Promise<void> {
    if (this.pollingInFlight) return;
    this.pollingInFlight = true;
    try {
      const nowMs = Date.now();
      const rows = await this.db
        .select({
          account: yktAccounts,
          user: users,
        })
        .from(yktAccounts)
        .innerJoin(users, eq(yktAccounts.userId, users.id))
        .where(eq(yktAccounts.monitorEnabled, true));

      for (const { account, user } of rows) {
        const isMembershipValid =
          user.role === 'ADMIN' ||
          (user.membershipExpiresAt !== null && user.membershipExpiresAt.getTime() > nowMs);

        if (user.status !== 'ACTIVE' || !isMembershipValid || account.sessionStatus !== 'VALID') {
          await this.stopAccountMonitoring(account.id);
          continue;
        }

        const intervalSec = Math.max(this.config.minPollIntervalSec, account.pollIntervalSec);
        const jitterMs = Math.floor((Math.random() * 6 - 3) * 1000);
        const lastPollMs = account.lastPollAt?.getTime() ?? 0;
        if (nowMs - lastPollMs < intervalSec * 1000 + jitterMs) {
          continue;
        }

        await this.pollSingleAccount(account, user.maxConcurrentLessons);
      }
    } finally {
      this.pollingInFlight = false;
    }
  }

  async pollSingleAccount(
    account: typeof yktAccounts.$inferSelect,
    maxConcurrentLessons: number,
  ): Promise<void> {
    const domain = assertYktDomain(account.domain);
    const sessionId = this.secretBox.decrypt(account.sessionEncrypted);

    await this.db
      .update(yktAccounts)
      .set({ lastPollAt: new Date(), updatedAt: new Date() })
      .where(eq(yktAccounts.id, account.id));

    let lessons: YktActiveLesson[];
    try {
      lessons = await this.gateway.fetchActiveLessons(domain, sessionId);
    } catch (err) {
      if (err instanceof YktSessionExpiredError) {
        await this.handleAccountSessionExpired(account.userId, account.id, account.displayName);
      } else {
        await this.db
          .update(yktAccounts)
          .set({ lastError: err instanceof Error ? err.message : '轮询课堂失败', updatedAt: new Date() })
          .where(eq(yktAccounts.id, account.id));
      }
      return;
    }

    // 加载该账号选中的课程
    const courses = await this.db
      .select()
      .from(yktCourses)
      .where(eq(yktCourses.yktAccountId, account.id));

    const selectedClassrooms = new Set(
      courses.length === 0
        ? lessons.map((l) => l.classroomId)
        : courses.filter((c) => c.selected).map((c) => c.classroomId),
    );

    const activeIds = new Set<string>();
    for (const lesson of lessons) {
      if (lesson.classroomId && !selectedClassrooms.has(lesson.classroomId)) continue;
      activeIds.add(lesson.id);

      const runnerKey = `${account.id}:${lesson.id}`;
      if (this.runners.has(runnerKey)) continue;

      const userActiveCount = Array.from(this.runners.values()).filter(
        (r) => r.userId === account.userId && !r.stopped,
      ).length;
      if (userActiveCount >= maxConcurrentLessons) {
        await this.recordLessonEvent(
          account.userId,
          account.id,
          lesson.id,
          lesson.courseName,
          'SYSTEM',
          `已达并发课堂上限（${maxConcurrentLessons} 堂），暂未接入《${lesson.courseName}》`,
        );
        continue;
      }

      const cooldownUntil = this.entryCooldownUntil.get(runnerKey) ?? 0;
      if (Date.now() < cooldownUntil) continue;

      await this.enterAndMonitorLesson(account, domain, sessionId, lesson);
    }

    // 清理已下课的 Runner
    for (const [key, runner] of this.runners.entries()) {
      if (runner.yktAccountId === account.id && !activeIds.has(runner.lesson.id)) {
        this.stopRunner(runner);
        this.runners.delete(key);
      }
    }
  }

  private async enterAndMonitorLesson(
    account: typeof yktAccounts.$inferSelect,
    domain: YktDomainHost,
    sessionId: string,
    lesson: YktActiveLesson,
  ): Promise<void> {
    const runnerKey = `${account.id}:${lesson.id}`;
    let access: YktLessonAccess;
    try {
      access = await this.gateway.checkInLesson(domain, sessionId, lesson);
    } catch (err) {
      if (err instanceof YktSessionExpiredError) {
        await this.handleAccountSessionExpired(account.userId, account.id, account.displayName);
        return;
      }
      this.entryCooldownUntil.set(runnerKey, Date.now() + 60_000);
      if (err instanceof YktLessonEntryError && err.issue === 'DYNAMIC_QR') {
        const alertKey = `${runnerKey}:dynamic_qr`;
        if (!this.dynamicQrAlerted.has(alertKey)) {
          this.dynamicQrAlerted.add(alertKey);
          await this.recordLessonEvent(
            account.userId,
            account.id,
            lesson.id,
            lesson.courseName,
            'DYNAMIC_QR',
            `《${lesson.courseName}》开启了动态二维码签到！请立即打开官方雨课堂扫描现场二维码完成考勤。`,
            { code: err.code },
            true,
          );
        }
        return;
      }
      await this.recordLessonEvent(
        account.userId,
        account.id,
        lesson.id,
        lesson.courseName,
        'ERROR',
        `进入《${lesson.courseName}》失败：${err instanceof Error ? err.message : '未知错误'}`,
      );
      return;
    }

    await this.recordLessonEvent(
      account.userId,
      account.id,
      lesson.id,
      lesson.courseName,
      'SIGN_IN',
      `已进入《${lesson.courseName}》课堂监测（考勤状态请以官方雨课堂为准）`,
    );

    const automation = new LessonAutomationEngine({
      userId: account.userId,
      yktAccountId: account.id,
      domain,
      sessionId,
      access,
      gateway: this.gateway,
      aiSolver: this.aiSolver,
      getRule: async () => this.resolveEffectiveRule(account.userId, account.id, lesson.classroomId),
      getAiKeys: async () => this.loadUserAiKeys(account.userId),
      recordEvent: async (kind, summary, payload, urgent) => {
        await this.recordLessonEvent(
          account.userId,
          account.id,
          lesson.id,
          lesson.courseName,
          kind,
          summary,
          payload,
          urgent,
        );
      },
      upsertPendingAnswer: async (rec) => {
        const existing = await this.db
          .select({ id: pendingAnswers.id })
          .from(pendingAnswers)
          .where(
            and(
              eq(pendingAnswers.yktAccountId, account.id),
              eq(pendingAnswers.lessonId, lesson.id),
              eq(pendingAnswers.problemId, rec.problemId),
            ),
          )
          .limit(1);

        let id: string;
        if (existing[0]) {
          id = existing[0].id;
          await this.db
            .update(pendingAnswers)
            .set({
              aiAnswerJson: rec.aiAnswer,
              autoFallback: rec.autoFallback,
              deadlineAt: rec.deadlineAt,
              status: 'PENDING',
              updatedAt: new Date(),
            })
            .where(eq(pendingAnswers.id, id));
        } else {
          const inserted = await this.db
            .insert(pendingAnswers)
            .values({
              userId: account.userId,
              yktAccountId: account.id,
              lessonId: lesson.id,
              courseName: lesson.courseName,
              problemId: rec.problemId,
              problemType: rec.problemType,
              optionsJson: rec.options,
              maxChoices: rec.maxChoices,
              blanksCount: rec.blanksCount,
              slideCoverUrl: rec.slideCoverUrl,
              aiAnswerJson: rec.aiAnswer,
              autoFallback: rec.autoFallback,
              deadlineAt: rec.deadlineAt,
              status: 'PENDING',
            })
            .returning({ id: pendingAnswers.id });
          id = inserted[0]!.id;
        }

        await this.eventBus.publish({
          userId: account.userId,
          type: 'PENDING_ANSWER',
          data: {
            id,
            yktAccountId: account.id,
            lessonId: lesson.id,
            courseName: lesson.courseName,
            ...rec,
            deadlineAt: rec.deadlineAt?.toISOString() ?? null,
          },
        });
        return id;
      },
      updatePendingStatus: async (problemId, status, resultNote) => {
        await this.db
          .update(pendingAnswers)
          .set({ status, resultNote, updatedAt: new Date() })
          .where(
            and(
              eq(pendingAnswers.yktAccountId, account.id),
              eq(pendingAnswers.lessonId, lesson.id),
              eq(pendingAnswers.problemId, problemId),
            ),
          );
        await this.eventBus.publish({
          userId: account.userId,
          type: 'PENDING_ANSWER_UPDATED',
          data: { yktAccountId: account.id, lessonId: lesson.id, problemId, status, resultNote },
        });
      },
      onSessionExpired: async () => {
        await this.handleAccountSessionExpired(account.userId, account.id, account.displayName);
      },
      onPresentationLoaded: async (presentationId, slides) => {
        const entries = slides
          .filter((s) => Boolean(s.cover))
          .map((s) => ({
            index: s.index,
            cover: s.cover,
            hasProblem: s.hasProblem,
            ...(s.problem ? { problemType: s.problem.type } : {}),
          }));
        if (entries.length === 0) return;
        const problemCount = entries.filter((e) => e.hasProblem).length;
        const now = new Date();
        const dateTag = `${now.getMonth() + 1}月${now.getDate()}日`;
        await this.db
          .insert(coursewareArchives)
          .values({
            userId: account.userId,
            yktAccountId: account.id,
            classroomId: lesson.classroomId,
            courseName: lesson.courseName,
            sourceType: 'LESSON_LIVE',
            sourceId: presentationId,
            title: `${lesson.courseName} · ${dateTag}课堂课件`,
            slideCount: entries.length,
            problemCount,
            slidesJson: entries,
            capturedAt: now,
            updatedAt: now,
          })
          .onConflictDoUpdate({
            target: [
              coursewareArchives.yktAccountId,
              coursewareArchives.sourceType,
              coursewareArchives.sourceId,
            ],
            set: {
              slideCount: entries.length,
              problemCount,
              slidesJson: entries,
              updatedAt: now,
            },
          });
      },
    });

    const runner: ActiveLessonRunner = {
      key: runnerKey,
      userId: account.userId,
      yktAccountId: account.id,
      domain,
      lesson,
      access,
      connected: false,
      automation,
      retryCount: 0,
      stopped: false,
    };

    this.runners.set(runnerKey, runner);
    this.connectRunnerWs(runner, sessionId, account.yktUserId, account.displayName);
  }

  private connectRunnerWs(
    runner: ActiveLessonRunner,
    sessionId: string,
    yktUserId: string,
    displayName: string,
  ): void {
    if (runner.stopped) return;

    runner.wsHandle = this.gateway.connectLessonWs(
      runner.domain,
      sessionId,
      yktUserId,
      displayName,
      runner.access,
      {
        onFrame: (frame) => {
          if (frame.kind === 'connected') {
            runner.connected = true;
            runner.retryCount = 0;
            void this.eventBus.publish({
              userId: runner.userId,
              type: 'LESSON_STATUS',
              data: { lessonId: runner.lesson.id, courseName: runner.lesson.courseName, connected: true },
            });
          }
          void runner.automation.handleFrame(frame);
          if (frame.kind === 'lesson_finished') {
            this.stopRunner(runner);
            this.runners.delete(runner.key);
          }
        },
        onError: () => {
          runner.connected = false;
          this.scheduleReconnect(runner, sessionId, yktUserId, displayName);
        },
        onClose: (code) => {
          runner.connected = false;
          if (!runner.stopped) {
            // 1000/1001 正常服务端轮换，1秒静默重连
            if (code === 1000 || code === 1001) {
              runner.retryCount = 0;
            }
            this.scheduleReconnect(runner, sessionId, yktUserId, displayName);
          }
        },
      },
    );
  }

  private scheduleReconnect(
    runner: ActiveLessonRunner,
    sessionId: string,
    yktUserId: string,
    displayName: string,
  ): void {
    if (runner.stopped || runner.reconnectTimer) return;
    const delayMs = BACKOFF_MS[Math.min(runner.retryCount, BACKOFF_MS.length - 1)] ?? 30_000;
    runner.retryCount += 1;

    runner.reconnectTimer = setTimeout(async () => {
      runner.reconnectTimer = undefined;
      if (runner.stopped) return;

      // 连续 3 次重连失败时主动刷新课堂凭据
      if (runner.retryCount >= 3) {
        try {
          const freshAccess = await this.gateway.checkInLesson(runner.domain, sessionId, runner.lesson);
          runner.access = freshAccess;
          runner.automation.updateAccess(freshAccess);
        } catch (err) {
          if (err instanceof YktSessionExpiredError) {
            await this.handleAccountSessionExpired(runner.userId, runner.yktAccountId, displayName);
            return;
          }
        }
      }
      this.connectRunnerWs(runner, sessionId, yktUserId, displayName);
    }, delayMs);
  }

  private stopRunner(runner: ActiveLessonRunner): void {
    runner.stopped = true;
    runner.connected = false;
    if (runner.reconnectTimer) {
      clearTimeout(runner.reconnectTimer);
      runner.reconnectTimer = undefined;
    }
    runner.wsHandle?.close();
    runner.automation.dispose();
  }

  async syncAllActiveHomeworks(): Promise<void> {
    if (this.hwSyncInFlight) return;
    this.hwSyncInFlight = true;
    try {
      const nowMs = Date.now();
      const rows = await this.db
        .select({ account: yktAccounts, user: users })
        .from(yktAccounts)
        .innerJoin(users, eq(yktAccounts.userId, users.id))
        .where(eq(yktAccounts.monitorEnabled, true));

      for (const { account, user } of rows) {
        const valid =
          user.role === 'ADMIN' ||
          (user.membershipExpiresAt !== null && user.membershipExpiresAt.getTime() > nowMs);
        if (!valid || user.status !== 'ACTIVE' || account.sessionStatus !== 'VALID') continue;
        await this.syncHomeworksForAccount(account);
      }
    } finally {
      this.hwSyncInFlight = false;
    }
  }

  async syncHomeworksForAccount(
    account: typeof yktAccounts.$inferSelect,
  ): Promise<{ syncedCount: number; notifiedCount: number }> {
    const domain = assertYktDomain(account.domain);
    const sessionId = this.secretBox.decrypt(account.sessionEncrypted);

    const courses = await this.db
      .select()
      .from(yktCourses)
      .where(and(eq(yktCourses.yktAccountId, account.id), eq(yktCourses.selected, true)));

    let syncedCount = 0;
    let notifiedCount = 0;

    for (const course of courses) {
      let items;
      try {
        items = await fetchCourseHomeworks(this.gateway, domain, sessionId, {
          classroomId: course.classroomId,
          courseName: course.courseName,
          classroomName: course.classroomName,
          teacherName: course.teacherName,
        });
      } catch (err) {
        if (err instanceof YktSessionExpiredError) {
          await this.handleAccountSessionExpired(account.userId, account.id, account.displayName);
          break;
        }
        continue;
      }

      for (const item of items) {
        syncedCount += 1;
        const contentHash = computeHomeworkContentHash({
          title: item.title,
          contentSummary: item.contentSummary,
          deadlineAt: item.deadlineAt,
        });

        const existing = await this.db
          .select()
          .from(homeworks)
          .where(
            and(
              eq(homeworks.yktAccountId, account.id),
              eq(homeworks.hwType, item.hwType),
              eq(homeworks.hwId, item.hwId),
            ),
          )
          .limit(1);

        const isNew = !existing[0];
        const changed = existing[0] && existing[0].lastNotifiedHash !== contentHash;
        const notExpired = !item.deadlineAt || item.deadlineAt.getTime() > Date.now();

        if (isNew) {
          await this.db.insert(homeworks).values({
            userId: account.userId,
            yktAccountId: account.id,
            classroomId: item.classroomId,
            courseName: item.courseName,
            hwType: item.hwType,
            hwId: item.hwId,
            leafId: item.leafId,
            title: item.title,
            contentSummary: item.contentSummary,
            deadlineAt: item.deadlineAt,
            contentHash,
            lastNotifiedHash: notExpired ? contentHash : '',
            detailUrl: item.detailUrl,
          });
        } else {
          await this.db
            .update(homeworks)
            .set({
              title: item.title,
              contentSummary: item.contentSummary,
              deadlineAt: item.deadlineAt,
              contentHash,
              lastNotifiedHash: changed ? contentHash : existing[0]!.lastNotifiedHash,
              updatedAt: new Date(),
            })
            .where(eq(homeworks.id, existing[0]!.id));
        }

        if ((isNew && notExpired) || changed) {
          notifiedCount += 1;
          const deadlineText = item.deadlineAt
            ? `截止：${item.deadlineAt.toLocaleString('zh-CN', { timeZone: 'Asia/Shanghai' })}`
            : '截止时间待核对';
          const prefix = isNew ? '新作业发布' : '作业要求或截止时间变更';
          await this.recordLessonEvent(
            account.userId,
            account.id,
            '',
            item.courseName,
            'HOMEWORK',
            `【${prefix}】${item.courseName} - ${item.title}（${deadlineText}）`,
            { hwId: item.hwId, hwType: item.hwType, detailUrl: item.detailUrl },
          );
        }
      }
    }

    if (syncedCount > 0) {
      await this.eventBus.publish({
        userId: account.userId,
        type: 'HOMEWORK_UPDATED',
        data: { yktAccountId: account.id, syncedCount, notifiedCount },
      });
    }
    return { syncedCount, notifiedCount };
  }

  private async resolveEffectiveRule(
    userId: string,
    yktAccountId: string,
    classroomId: string,
  ): Promise<CourseRule> {
    const [settingsRow, courseRow] = await Promise.all([
      this.db.select().from(userSettings).where(eq(userSettings.userId, userId)).limit(1),
      classroomId
        ? this.db
            .select()
            .from(yktCourses)
            .where(and(eq(yktCourses.yktAccountId, yktAccountId), eq(yktCourses.classroomId, classroomId)))
            .limit(1)
        : Promise.resolve([]),
    ]);

    const base = settingsRow[0]?.globalRuleJson ?? DEFAULT_COURSE_RULE;
    const override = courseRow[0]?.ruleOverrideJson;
    return override ? { ...base, ...override } : base;
  }

  private async loadUserAiKeys(userId: string): Promise<DecryptedAiKey[]> {
    const rows = await this.db
      .select()
      .from(userAiKeys)
      .where(and(eq(userAiKeys.userId, userId), eq(userAiKeys.enabled, true)))
      .orderBy(asc(userAiKeys.priority), asc(userAiKeys.createdAt));

    const decrypted: DecryptedAiKey[] = [];
    for (const row of rows) {
      try {
        decrypted.push({
          id: row.id,
          name: row.name,
          provider: row.provider,
          apiKey: this.secretBox.decrypt(row.apiKeyEncrypted),
          baseUrl: row.baseUrl,
          model: row.model,
        });
      } catch {
        // Skip undecryptable key
      }
    }
    return decrypted;
  }

  private async handleAccountSessionExpired(
    userId: string,
    yktAccountId: string,
    displayName: string,
  ): Promise<void> {
    await this.stopAccountMonitoring(yktAccountId);
    await this.db
      .update(yktAccounts)
      .set({
        sessionStatus: 'EXPIRED',
        monitorEnabled: false,
        lastError: '登录会话已失效，请重新扫码绑定',
        updatedAt: new Date(),
      })
      .where(eq(yktAccounts.id, yktAccountId));

    await this.recordLessonEvent(
      userId,
      yktAccountId,
      '',
      '',
      'ERROR',
      `雨课堂账号「${displayName}」登录已失效，已自动暂停该账号监测，请重新扫码登录`,
      undefined,
      true,
    );
  }

  private async recordLessonEvent(
    userId: string,
    yktAccountId: string | null,
    lessonId: string,
    courseName: string,
    kind: EventKind,
    summary: string,
    payload?: Record<string, unknown>,
    urgent = false,
  ): Promise<void> {
    await this.db.insert(lessonEvents).values({
      userId,
      yktAccountId,
      lessonId,
      courseName,
      kind,
      summary,
      payloadJson: payload ?? null,
    });

    await this.notifier.dispatch({
      userId,
      kind,
      title: courseName ? `${courseName}` : '雨课云助手通知',
      body: summary,
      url: kind === 'HOMEWORK' ? '/messages?tab=homework' : '/',
      urgent,
      extra: { lessonId, courseName, ...(payload ?? {}) },
    });
  }

  private async pruneOldEvents(): Promise<void> {
    const cutoff = new Date(Date.now() - this.config.eventRetentionDays * 24 * 3600 * 1000);
    await this.db.delete(lessonEvents).where(lt(lessonEvents.createdAt, cutoff));
  }
}
