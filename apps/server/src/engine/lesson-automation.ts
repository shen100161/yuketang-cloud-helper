import type { AnswerMode, CourseRule, EventKind, YktDomainHost } from '@ykt/shared';
import type { AiSolveResult, AiSolver, DecryptedAiKey } from '../ai/client.js';
import type { YuketangGateway } from '../yuketang/client.js';
import { computeQuestionDeadlineMs } from '../yuketang/protocol.js';
import {
  YktActionError,
  YktSessionExpiredError,
  type AnswerPayload,
  type YktLessonAccess,
  type YktLessonFrame,
  type YktQuestion,
  type YktSlide,
} from '../yuketang/types.js';

export interface PendingAnswerRecord {
  id: string;
  problemId: string;
  problemType: number;
  options: string[];
  maxChoices: number;
  blanksCount: number;
  slideCoverUrl: string;
  aiAnswer: {
    choices?: string[];
    text?: string;
    blanks?: string[];
    confidence?: number;
    reasoning?: string;
    provider?: string;
  } | null;
  autoFallback: boolean;
  deadlineAt: Date | null;
}

export interface LessonAutomationDeps {
  userId: string;
  yktAccountId: string;
  domain: YktDomainHost;
  sessionId: string;
  access: YktLessonAccess;
  gateway: YuketangGateway;
  aiSolver: AiSolver;
  getRule: () => Promise<CourseRule>;
  getAiKeys: () => Promise<DecryptedAiKey[]>;
  recordEvent: (kind: EventKind, summary: string, payload?: Record<string, unknown>, urgent?: boolean) => Promise<void>;
  upsertPendingAnswer: (record: Omit<PendingAnswerRecord, 'id'>) => Promise<string>;
  updatePendingStatus: (
    problemId: string,
    status: 'PENDING' | 'SUBMITTED' | 'SKIPPED' | 'EXPIRED' | 'FAILED',
    resultNote: string,
  ) => Promise<void>;
  onSessionExpired: () => Promise<void>;
  onPresentationLoaded?: (presentationId: string, slides: YktSlide[]) => Promise<void>;
  now?: () => number;
  random?: () => number;
}

export function resolveModeForQuestion(rule: CourseRule, problemType: number): AnswerMode {
  switch (problemType) {
    case 1:
      return rule.single;
    case 2:
      return rule.multiple;
    case 3:
      return rule.vote;
    case 4:
      return rule.fillBlank;
    case 5:
      return rule.shortAnswer;
    default:
      // 未知题型安全降级为半自动（仅推图和建议，不盲交）
      return 'SEMI_AUTO';
  }
}

export function formatAnswerSummary(answer: AnswerPayload): string {
  if (answer.kind === 'choices') return answer.choices.join(' ');
  if (answer.kind === 'blanks') return answer.blanks.join(' / ');
  return answer.text.trim() || '（空白）';
}

export class LessonAutomationEngine {
  private access: YktLessonAccess;
  private serverOffsetMs = 0;
  private readonly slidesByPres = new Map<string, YktSlide[]>();
  private readonly questionsById = new Map<string, YktQuestion>();
  private readonly questionBySlideId = new Map<string, YktQuestion>();
  private readonly deadlineHints = new Map<string, number>();
  private readonly claimed = new Set<string>();
  private readonly handled = new Set<string>();
  private readonly attempts = new Map<string, number>();
  private readonly timers = new Map<string, NodeJS.Timeout>();
  private readonly pendingPayloads = new Map<
    string,
    { question: YktQuestion; answer: AnswerPayload | null; source: string; deadlineMs: number | null }
  >();
  private disposed = false;

  private readonly now: () => number;
  private readonly random: () => number;

  constructor(private readonly deps: LessonAutomationDeps) {
    this.access = deps.access;
    this.now = deps.now ?? (() => Date.now());
    this.random = deps.random ?? (() => Math.random());
  }

  updateAccess(access: YktLessonAccess): void {
    this.access = access;
  }

  dispose(): void {
    this.disposed = true;
    for (const timer of this.timers.values()) {
      clearTimeout(timer);
    }
    this.timers.clear();
  }

  private serverNow(): number {
    return this.now() + this.serverOffsetMs;
  }

  async handleFrame(frame: YktLessonFrame): Promise<void> {
    if (this.disposed) return;

    try {
      if (frame.kind === 'hello_snapshot') {
        if (frame.serverDt && frame.serverDt > 0) {
          this.serverOffsetMs = Math.max(this.serverOffsetMs, frame.serverDt - this.now());
        }
        for (const presId of frame.presentationIds) {
          await this.loadPresentation(presId);
        }
        for (const probId of frame.unlockedIds) {
          await this.tryTriggerQuestion(probId, '');
        }
      } else if (frame.kind === 'presentation_changed') {
        await this.loadPresentation(frame.presentationId);
      } else if (frame.kind === 'question_unlocked') {
        if (frame.serverDt && frame.serverDt > 0) {
          this.serverOffsetMs = Math.max(this.serverOffsetMs, frame.serverDt - this.now());
        }
        if (frame.limitSeconds > 0) {
          this.deadlineHints.set(
            frame.problemId,
            this.serverNow() + Math.round(frame.limitSeconds * 1000),
          );
        }
        await this.deps.recordEvent(
          'QUESTION',
          `老师发布了新题目（${frame.problemId}）`,
          { problemId: frame.problemId, limitSeconds: frame.limitSeconds },
          true,
        );
        await this.tryTriggerQuestion(frame.problemId, frame.presentationId);
      } else if (frame.kind === 'called') {
        await this.deps.recordEvent(
          'CALL',
          `老师正在点名：${frame.studentName}，请立即关注课堂！`,
          { studentName: frame.studentName },
          true,
        );
      } else if (frame.kind === 'lesson_finished') {
        await this.deps.recordEvent('LESSON_END', '本堂课已结束，监测已自动收尾');
        this.dispose();
      }
    } catch (err) {
      if (err instanceof YktSessionExpiredError) {
        await this.deps.onSessionExpired();
        this.dispose();
        return;
      }
      await this.deps.recordEvent('ERROR', '处理课堂消息时出现临时异常，等待后续同步重试');
    }
  }

  private async loadPresentation(presentationId: string): Promise<boolean> {
    if (!presentationId) return false;
    try {
      const slides = await this.deps.gateway.fetchPresentation(
        this.deps.domain,
        this.deps.sessionId,
        this.access,
        presentationId,
      );
      this.slidesByPres.set(presentationId, slides);
      for (const slide of slides) {
        if (slide.problem) {
          this.questionsById.set(slide.problem.id, slide.problem);
          if (slide.id) this.questionBySlideId.set(slide.id, slide.problem);
          if (slide.problem.answered) {
            this.handled.add(slide.problem.id);
          }
        }
      }
      if (slides.length > 0 && this.deps.onPresentationLoaded) {
        void this.deps.onPresentationLoaded(presentationId, slides).catch(() => {});
      }
      return true;
    } catch (err) {
      if (err instanceof YktSessionExpiredError) throw err;
      return false;
    }
  }

  private collectContextCovers(question: YktQuestion, count: number): string[] {
    if (count <= 0) return [];
    const slides = this.slidesByPres.get(question.presentationId);
    if (!slides || slides.length === 0) return [];

    const qIdx = slides.findIndex(
      (s) => s.problem?.id === question.id || (question.slideId && s.id === question.slideId),
    );
    if (qIdx <= 0) return [];

    // 严格跳过所有历史题目页，仅向前收集纯讲义 PPT 封面（避免连发多题时把旧题目喂给 AI 导致答成上一题）
    const limit = Math.min(count, 4);
    const seen = new Set<string>();
    if (question.cover) seen.add(question.cover);
    const collected: string[] = [];

    for (let i = qIdx - 1; i >= 0 && collected.length < limit; i -= 1) {
      const slide = slides[i];
      if (!slide || slide.hasProblem || slide.problem) continue;
      if (!slide.cover || seen.has(slide.cover)) continue;
      seen.add(slide.cover);
      collected.push(slide.cover);
    }

    return collected.reverse();
  }

  private async tryTriggerQuestion(rawId: string, presentationId: string): Promise<void> {
    let q = this.questionsById.get(rawId) ?? this.questionBySlideId.get(rawId);
    if (!q && presentationId) {
      await this.loadPresentation(presentationId);
      q = this.questionsById.get(rawId) ?? this.questionBySlideId.get(rawId);
    }
    if (!q) {
      await this.deps.recordEvent('ANSWER', `题目 ${rawId} 的课件尚未就绪，暂无法识别`);
      return;
    }
    if (q.answered || this.handled.has(q.id) || this.claimed.has(q.id)) {
      return;
    }

    const rule = await this.deps.getRule();
    const mode = resolveModeForQuestion(rule, q.type);
    if (mode === 'OFF') {
      await this.deps.recordEvent('ANSWER', `题目 ${q.id}：当前题型自动/半自动答题已关闭`);
      this.handled.add(q.id);
      return;
    }

    this.claimed.add(q.id);
    // 异步执行答题流程，不阻塞后续课堂 WS 帧
    void this.runQuestionFlow(q, rule, mode).catch(async (err) => {
      this.claimed.delete(q.id);
      if (err instanceof YktSessionExpiredError) {
        await this.deps.onSessionExpired();
        this.dispose();
      }
    });
  }

  private buildFallbackAnswer(q: YktQuestion): AnswerPayload | null {
    if (q.type === 5) return { kind: 'text', text: ' ' };
    if (q.type === 4) {
      return { kind: 'blanks', blanks: Array.from({ length: Math.max(1, q.blanksCount) }, () => ' ') };
    }
    if (q.options.length === 0) return null;
    const shuffled = [...q.options].sort(() => this.random() - 0.5);
    const count =
      q.type === 1 ? 1 : Math.max(1, Math.floor(this.random() * q.maxChoices) + 1);
    return { kind: 'choices', choices: shuffled.slice(0, count) };
  }

  private async runQuestionFlow(q: YktQuestion, rule: CourseRule, mode: AnswerMode): Promise<void> {
    const deadlineMs = computeQuestionDeadlineMs(q, this.deadlineHints.get(q.id));
    const remainingMs = deadlineMs !== null ? deadlineMs - this.serverNow() : null;
    if (remainingMs !== null && remainingMs <= 0) {
      this.handled.add(q.id);
      this.claimed.delete(q.id);
      await this.deps.recordEvent('ANSWER', `题目 ${q.id} 已超过截止时间，跳过提交`);
      return;
    }

    const keys = await this.deps.getAiKeys();
    const contextCovers = this.collectContextCovers(q, rule.contextSlidesCount);
    const aiBudgetMs =
      remainingMs !== null ? Math.min(45_000, Math.max(4_000, remainingMs - 5_000)) : 45_000;

    let aiResult: AiSolveResult | null = null;
    let aiFailureReason = '';
    if (keys.length > 0 && q.cover) {
      try {
        aiResult = await this.deps.aiSolver.solve({
          question: q,
          contextCoverUrls: contextCovers,
          keys,
          totalBudgetMs: aiBudgetMs,
        });
      } catch (err) {
        aiFailureReason = err instanceof Error ? err.message : 'AI 推理失败';
      }
    } else if (keys.length === 0) {
      aiFailureReason = '未配置可用 AI 密钥';
    } else {
      aiFailureReason = '题目缺少课件截图';
    }

    if (this.disposed) return;

    const lowConfidence = aiResult !== null && aiResult.confidence < rule.minConfidenceForAuto;
    let chosenAnswer: AnswerPayload | null = aiResult?.payload ?? null;
    let sourceLabel = aiResult ? `AI(${aiResult.provider})` : '';

    // 决定是否走安全降级（转半自动提醒）还是允许随机/空白兜底
    const shouldProtect = !aiResult || lowConfidence;
    if (shouldProtect && !rule.allowRandomOrBlankOnAiFailure) {
      // 安全优先：推送高优半自动卡片由用户手动决定，不自动乱交
      await this.enterSemiAutoState(
        q,
        aiResult,
        chosenAnswer,
        false,
        deadlineMs,
        lowConfidence
          ? `AI 置信度偏低（${Math.round((aiResult?.confidence ?? 0) * 100)}%），已转半自动待你确认`
          : `AI 答题未成功（${aiFailureReason}），已转半自动提醒，请手动确认或前往官方端作答`,
      );
      return;
    }

    if (!chosenAnswer && rule.allowRandomOrBlankOnAiFailure) {
      chosenAnswer = this.buildFallbackAnswer(q);
      sourceLabel = q.type === 5 || q.type === 4 ? '空白兜底' : '随机兜底';
      await this.deps.recordEvent(
        'ANSWER',
        `题目 ${q.id}：AI 未能作答（${aiFailureReason}），按规则启用${sourceLabel}`,
      );
    }

    // 半自动 / 半自动+超时兜底模式
    if (mode === 'SEMI_AUTO' || mode === 'SEMI_AUTO_FALLBACK') {
      const enableAutoFallback = mode === 'SEMI_AUTO_FALLBACK' && chosenAnswer !== null;
      await this.enterSemiAutoState(
        q,
        aiResult,
        chosenAnswer,
        enableAutoFallback,
        deadlineMs,
        enableAutoFallback
          ? `AI 建议：${chosenAnswer ? formatAnswerSummary(chosenAnswer) : '无'}（截止前若未操作将自动提交）`
          : `AI 建议：${chosenAnswer ? formatAnswerSummary(chosenAnswer) : '无'}（等待你确认提交）`,
      );

      if (enableAutoFallback && chosenAnswer) {
        const waitMs = this.computeNearDeadlineWaitMs(deadlineMs, rule);
        const timer = setTimeout(() => {
          this.timers.delete(q.id);
          void this.executePendingAutoFallback(q.id);
        }, waitMs);
        this.timers.set(q.id, timer);
      }
      return;
    }

    // 全自动模式
    if (!chosenAnswer) {
      this.claimed.delete(q.id);
      return;
    }

    const waitMs = rule.nearDeadline ? this.computeNearDeadlineWaitMs(deadlineMs, rule) : 0;
    if (waitMs > 0) {
      const timer = setTimeout(() => {
        this.timers.delete(q.id);
        void this.submitWithGuards(q, chosenAnswer!, sourceLabel, deadlineMs).finally(() => {
          this.claimed.delete(q.id);
        });
      }, waitMs);
      this.timers.set(q.id, timer);
    } else {
      await this.submitWithGuards(q, chosenAnswer, sourceLabel, deadlineMs);
      this.claimed.delete(q.id);
    }
  }

  private computeNearDeadlineWaitMs(deadlineMs: number | null, rule: CourseRule): number {
    if (deadlineMs === null) return 0;
    const minSec = Math.min(rule.nearDeadlineMinSec, rule.nearDeadlineMaxSec);
    const maxSec = Math.max(rule.nearDeadlineMinSec, rule.nearDeadlineMaxSec);
    const leadMs = Math.round((minSec + this.random() * (maxSec - minSec)) * 1000);
    return Math.max(0, deadlineMs - this.serverNow() - leadMs);
  }

  private async enterSemiAutoState(
    q: YktQuestion,
    aiResult: AiSolveResult | null,
    suggestedAnswer: AnswerPayload | null,
    autoFallback: boolean,
    deadlineMs: number | null,
    summaryNote: string,
  ): Promise<void> {
    this.pendingPayloads.set(q.id, {
      question: q,
      answer: suggestedAnswer,
      source: aiResult ? `AI(${aiResult.provider})` : '兜底',
      deadlineMs,
    });

    const aiAnswerJson = aiResult
      ? {
          choices: aiResult.payload.kind === 'choices' ? aiResult.payload.choices : undefined,
          text: aiResult.payload.kind === 'text' ? aiResult.payload.text : undefined,
          blanks: aiResult.payload.kind === 'blanks' ? aiResult.payload.blanks : undefined,
          confidence: aiResult.confidence,
          reasoning: aiResult.reasoning,
          provider: `${aiResult.provider}/${aiResult.model}`,
        }
      : suggestedAnswer
        ? {
            choices: suggestedAnswer.kind === 'choices' ? suggestedAnswer.choices : undefined,
            text: suggestedAnswer.kind === 'text' ? suggestedAnswer.text : undefined,
            blanks: suggestedAnswer.kind === 'blanks' ? suggestedAnswer.blanks : undefined,
            confidence: 0,
            reasoning: summaryNote,
            provider: 'FALLBACK',
          }
        : null;

    await this.deps.upsertPendingAnswer({
      problemId: q.id,
      problemType: q.type,
      options: q.options,
      maxChoices: q.maxChoices,
      blanksCount: q.blanksCount,
      slideCoverUrl: q.cover,
      aiAnswer: aiAnswerJson,
      autoFallback,
      deadlineAt: deadlineMs ? new Date(deadlineMs) : null,
    });

    await this.deps.recordEvent(
      'QUESTION',
      `[半自动待确认] 题目 ${q.id}：${summaryNote}`,
      { problemId: q.id, autoFallback },
      true,
    );
  }

  private async executePendingAutoFallback(problemId: string): Promise<void> {
    if (this.disposed || this.handled.has(problemId)) return;
    const pending = this.pendingPayloads.get(problemId);
    if (!pending || !pending.answer) return;

    this.pendingPayloads.delete(problemId);
    const ok = await this.submitWithGuards(
      pending.question,
      pending.answer,
      `${pending.source}·超时兜底`,
      pending.deadlineMs,
    );
    await this.deps.updatePendingStatus(
      problemId,
      ok ? 'SUBMITTED' : 'FAILED',
      ok ? '超时前已自动兜底提交' : '自动兜底提交未确认，请在官方端核对',
    );
    this.claimed.delete(problemId);
  }

  /** 用户在手机端半自动卡片点击【确认/改选提交】 */
  async confirmManualSubmission(problemId: string, overrideAnswer?: AnswerPayload): Promise<{ ok: boolean; note: string }> {
    const timer = this.timers.get(problemId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(problemId);
    }

    const pending = this.pendingPayloads.get(problemId);
    const q = pending?.question ?? this.questionsById.get(problemId);
    if (!q) {
      return { ok: false, note: '该课堂题目已过期或课堂连接已结束' };
    }

    const answerToSend = overrideAnswer ?? pending?.answer;
    if (!answerToSend) {
      return { ok: false, note: '缺少可提交的答案内容' };
    }

    this.pendingPayloads.delete(problemId);
    const ok = await this.submitWithGuards(
      q,
      answerToSend,
      overrideAnswer ? '人工确认修改' : '人工确认AI建议',
      pending?.deadlineMs ?? computeQuestionDeadlineMs(q),
    );
    const note = ok ? `已提交：${formatAnswerSummary(answerToSend)}` : '提交未确认，请前往官方雨课堂核对';
    await this.deps.updatePendingStatus(problemId, ok ? 'SUBMITTED' : 'FAILED', note);
    this.claimed.delete(problemId);
    return { ok, note };
  }

  /** 用户在手机端点击【跳过本题】 */
  async skipPending(problemId: string): Promise<void> {
    const timer = this.timers.get(problemId);
    if (timer) {
      clearTimeout(timer);
      this.timers.delete(problemId);
    }
    this.pendingPayloads.delete(problemId);
    this.handled.add(problemId);
    this.claimed.delete(problemId);
    await this.deps.updatePendingStatus(problemId, 'SKIPPED', '已由用户手动跳过');
  }

  private async submitWithGuards(
    q: YktQuestion,
    answer: AnswerPayload,
    sourceLabel: string,
    deadlineMs: number | null,
  ): Promise<boolean> {
    if (this.disposed) return false;
    let forceStringId = false;
    let lastFailure = '未收到服务端成功确认';

    while ((this.attempts.get(q.id) ?? 0) < 3 && !this.disposed) {
      if (deadlineMs !== null && deadlineMs <= this.serverNow()) {
        this.handled.add(q.id);
        await this.deps.recordEvent('ANSWER', `题目 ${q.id} 已到截止时间，停止提交`);
        return false;
      }

      // 每次提交前强制复查课件，保护用户已在官方端提交的手动答案
      const loaded = await this.loadPresentation(q.presentationId);
      if (!loaded) {
        await this.deps.recordEvent('ANSWER', `题目 ${q.id}：提交前复查课件失败，暂缓提交以防覆盖手动答案`);
        return false;
      }

      const fresh = this.questionsById.get(q.id);
      if (!fresh) return false;
      if (fresh.answered || this.handled.has(q.id)) {
        this.handled.add(q.id);
        await this.deps.recordEvent('ANSWER', `题目 ${q.id} 检测到已有答案，保留现有提交（未覆盖）`);
        return true;
      }

      this.attempts.set(q.id, (this.attempts.get(q.id) ?? 0) + 1);
      try {
        await this.deps.gateway.submitAnswer(
          this.deps.domain,
          this.deps.sessionId,
          this.access,
          fresh,
          answer,
          this.now(),
          forceStringId,
        );
        this.handled.add(q.id);
        await this.deps.recordEvent(
          'ANSWER',
          `题目 ${q.id} 已提交（${sourceLabel}）：${formatAnswerSummary(answer).slice(0, 160)}`,
          { problemId: q.id, source: sourceLabel },
        );
        return true;
      } catch (err) {
        if (err instanceof YktSessionExpiredError) {
          await this.deps.onSessionExpired();
          this.dispose();
          return false;
        }
        if (err instanceof YktActionError) {
          lastFailure = err.message;
          if (
            !forceStringId &&
            typeof fresh.rawId === 'number' &&
            err.httpStatus === 400 &&
            err.code === 50400 &&
            (err.detail === null || err.detail === 'STRING_TYPE' || err.detail === 'PARAMETERS')
          ) {
            forceStringId = true;
          }
        } else {
          lastFailure = err instanceof Error ? err.message : '提交请求异常';
        }
      }

      if ((this.attempts.get(q.id) ?? 0) < 3) {
        await new Promise((r) => setTimeout(r, 350));
      }
    }

    // 第 3 次尝试结束后强制回查一次，防止响应丢失但服务端实际已落库
    if (await this.loadPresentation(q.presentationId)) {
      if (this.questionsById.get(q.id)?.answered) {
        this.handled.add(q.id);
        await this.deps.recordEvent('ANSWER', `题目 ${q.id} 回查已存在答案，确认保留提交`);
        return true;
      }
    }

    await this.deps.recordEvent(
      'ANSWER',
      `题目 ${q.id} 提交未确认（已达 3 次上限；${lastFailure}），请前往官方雨课堂核对`,
      { problemId: q.id },
      true,
    );
    return false;
  }
}
