import { DEFAULT_COURSE_RULE, type CourseRule } from '@ykt/shared';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { AiSolveInput, AiSolveResult, AiSolver } from '../src/ai/client.js';
import { parseAiRawResponse } from '../src/ai/parser.js';
import { LessonAutomationEngine } from '../src/engine/lesson-automation.js';
import { YuketangHttpClient } from '../src/yuketang/client.js';
import { MockYuketangServer } from './mock-ykt-server.js';

describe('LessonAutomationEngine: full-auto, semi-auto + fallback, manual protection & context slides', () => {
  let mock: MockYuketangServer;
  let gateway: YuketangHttpClient;

  beforeEach(async () => {
    mock = new MockYuketangServer();
    await mock.start();
    gateway = new YuketangHttpClient({
      endpointResolver: () => ({ httpBase: mock.httpBase, wsBase: mock.wsBase }),
    });
  });

  afterEach(async () => {
    await mock.stop();
  });

  it('parses structured JSON answers for single, multiple, blanks, and short answer', () => {
    const single = parseAiRawResponse(
      {
        id: '1', rawId: 1, slideId: 's1', slideIndex: 1, presentationId: 'p1',
        type: 1, options: ['A', 'B', 'C', 'D'], maxChoices: 1, blanksCount: 0,
        cover: '', limitSeconds: 60, sentAtMs: 0, answered: false, bodyText: '',
      },
      '```json\n{"choices":["B"],"confidence":0.92,"reasoning":"由定义直接得出"}\n```',
    );
    expect(single.payload).toEqual({ kind: 'choices', choices: ['B'] });
    expect(single.confidence).toBe(0.92);

    const blanks = parseAiRawResponse(
      {
        id: '2', rawId: 2, slideId: 's2', slideIndex: 2, presentationId: 'p1',
        type: 4, options: [], maxChoices: 0, blanksCount: 2,
        cover: '', limitSeconds: 60, sentAtMs: 0, answered: false, bodyText: '',
      },
      '{"blanks":["牛顿","莱布尼茨"],"confidence":0.88,"reasoning":"微积分奠基人"}',
    );
    expect(blanks.payload).toEqual({ kind: 'blanks', blanks: ['牛顿', '莱布尼茨'] });
  });

  it('passes preceding PPT slides as context, creates semi-auto pending card, and allows user override submit', async () => {
    const now = Date.now();
    mock.slides = [
      { id: 's1', index: 1, cover: `${mock.httpBase}/slides/1.png` },
      { id: 's2', index: 2, cover: `${mock.httpBase}/slides/2.png` },
      {
        id: 's3',
        index: 3,
        cover: `${mock.httpBase}/slides/3.png`,
        problem: {
          problemId: 7001,
          problemType: 1,
          options: [{ key: 'A' }, { key: 'B' }, { key: 'C' }, { key: 'D' }],
          limit: 60,
          sendTime: now,
          result: null,
        },
      },
    ];

    let capturedContextUrls: string[] = [];
    const fakeAi: AiSolver = {
      async solve(input: AiSolveInput): Promise<AiSolveResult> {
        capturedContextUrls = input.contextCoverUrls;
        return {
          payload: { kind: 'choices', choices: ['A'] },
          confidence: 0.91,
          reasoning: '前两页定理推导得 A',
          provider: 'DEEPSEEK',
          keyName: 'TestKey',
          model: 'deepseek-flash',
        };
      },
      async testKey() {
        return { ok: true, latencyMs: 10, message: 'ok' };
      },
    };

    const pendingCreated: string[] = [];
    const statuses: Array<{ id: string; status: string }> = [];
    const access = await gateway.checkInLesson('changjiang.yuketang.cn', 'sess', {
      id: '100', rawId: 100, classroomId: 'cls-101', courseName: '高等数学',
    });

    const engine = new LessonAutomationEngine({
      userId: 'u1',
      yktAccountId: 'a1',
      domain: 'changjiang.yuketang.cn',
      sessionId: 'sess',
      access,
      gateway,
      aiSolver: fakeAi,
      getRule: async (): Promise<CourseRule> => ({
        ...DEFAULT_COURSE_RULE,
        single: 'SEMI_AUTO',
        contextSlidesCount: 2,
      }),
      getAiKeys: async () => [
        { id: 'k1', name: 'TestKey', provider: 'DEEPSEEK', apiKey: 'sk-test', baseUrl: '', model: 'deepseek-flash' },
      ],
      recordEvent: async () => {},
      upsertPendingAnswer: async (rec) => {
        pendingCreated.push(rec.problemId);
        return 'pending-1';
      },
      updatePendingStatus: async (problemId, status) => {
        statuses.push({ id: problemId, status });
      },
      onSessionExpired: async () => {},
    });

    await engine.handleFrame({
      kind: 'hello_snapshot',
      presentationIds: ['pres-1'],
      unlockedIds: [],
    });
    await engine.handleFrame({
      kind: 'question_unlocked',
      problemId: '7001',
      presentationId: 'pres-1',
      limitSeconds: 60,
    });

    await new Promise((r) => setTimeout(r, 80));

    // 验证上下文收集了前两页 PPT 且半自动模式下未提前自动提交
    expect(capturedContextUrls).toEqual([
      `${mock.httpBase}/slides/1.png`,
      `${mock.httpBase}/slides/2.png`,
    ]);
    expect(pendingCreated).toEqual(['7001']);
    expect(mock.submittedAnswers).toHaveLength(0);

    // 用户在手机端改为 B 并一键确认提交
    const res = await engine.confirmManualSubmission('7001', { kind: 'choices', choices: ['B'] });
    expect(res.ok).toBe(true);
    expect(mock.submittedAnswers).toHaveLength(1);
    expect(mock.submittedAnswers[0]?.result).toEqual(['B']);
    expect(statuses).toEqual([{ id: '7001', status: 'SUBMITTED' }]);
    engine.dispose();
  });

  it('protects manual answer already submitted on official Rain Classroom & respects safety-first AI failure', async () => {
    const now = Date.now();
    mock.slides = [
      {
        id: 's1',
        index: 1,
        cover: `${mock.httpBase}/slides/1.png`,
        problem: {
          problemId: 8001,
          problemType: 1,
          options: [{ key: 'A' }, { key: 'B' }],
          limit: 60,
          sendTime: now,
          result: null,
        },
      },
      {
        id: 's2',
        index: 2,
        cover: `${mock.httpBase}/slides/2.png`,
        problem: {
          problemId: 8002,
          problemType: 1,
          options: [{ key: 'A' }, { key: 'B' }],
          limit: 60,
          sendTime: now,
          result: null,
        },
      },
    ];

    // 题目 8001：AI 推理期间用户在官方端手动提交了 B；题目 8002：AI 失败且未开随机兜底
    const failingAi: AiSolver = {
      async solve(input: AiSolveInput): Promise<AiSolveResult> {
        if (input.question.id === '8001') {
          // 模拟用户在官方端抢先手动提交了答案
          (mock.slides[0]!.problem as Record<string, unknown>).result = ['B'];
          return {
            payload: { kind: 'choices', choices: ['A'] },
            confidence: 0.95,
            reasoning: 'AI 选 A',
            provider: 'DEEPSEEK',
            keyName: 'TestKey',
            model: 'deepseek-flash',
          };
        }
        throw new Error('模拟 AI 余额不足');
      },
      async testKey() {
        return { ok: true, latencyMs: 10, message: 'ok' };
      },
    };

    const events: string[] = [];
    const pendingCreated: string[] = [];
    const access = await gateway.checkInLesson('changjiang.yuketang.cn', 'sess', {
      id: '200', rawId: 200, classroomId: 'cls-101', courseName: '大学物理',
    });

    const engine = new LessonAutomationEngine({
      userId: 'u1',
      yktAccountId: 'a1',
      domain: 'changjiang.yuketang.cn',
      sessionId: 'sess',
      access,
      gateway,
      aiSolver: failingAi,
      getRule: async (): Promise<CourseRule> => ({
        ...DEFAULT_COURSE_RULE,
        single: 'FULL_AUTO',
        nearDeadline: false,
        allowRandomOrBlankOnAiFailure: false,
      }),
      getAiKeys: async () => [
        { id: 'k1', name: 'TestKey', provider: 'DEEPSEEK', apiKey: 'sk-test', baseUrl: '', model: 'deepseek-flash' },
      ],
      recordEvent: async (_kind, summary) => {
        events.push(summary);
      },
      upsertPendingAnswer: async (rec) => {
        pendingCreated.push(rec.problemId);
        return `p-${rec.problemId}`;
      },
      updatePendingStatus: async () => {},
      onSessionExpired: async () => {},
    });

    await engine.handleFrame({ kind: 'hello_snapshot', presentationIds: ['pres-1'], unlockedIds: [] });
    await engine.handleFrame({ kind: 'question_unlocked', problemId: '8001', presentationId: 'pres-1', limitSeconds: 60 });
    await engine.handleFrame({ kind: 'question_unlocked', problemId: '8002', presentationId: 'pres-1', limitSeconds: 60 });

    await new Promise((r) => setTimeout(r, 100));

    // 8001 保护手动答案不覆盖；8002 安全优先不乱交而是转半自动强提醒
    expect(mock.submittedAnswers).toHaveLength(0);
    expect(events.some((e) => e.includes('8001') && e.includes('保留现有提交'))).toBe(true);
    expect(pendingCreated).toContain('8002');
    engine.dispose();
  });

  it('excludes previous quiz slides from contextCovers when consecutive questions are unlocked', async () => {
    const now = Date.now();
    mock.slides = [
      { id: 's1', index: 1, cover: `${mock.httpBase}/slides/lecture-1.png` },
      { id: 's2', index: 2, cover: `${mock.httpBase}/slides/lecture-2.png` },
      {
        id: 's3',
        index: 3,
        cover: `${mock.httpBase}/slides/quiz-1.png`,
        problem: {
          problemId: 9001,
          problemType: 1,
          options: [{ key: 'A' }, { key: 'B' }],
          limit: 60,
          sendTime: now,
          result: ['A'],
        },
      },
      {
        id: 's4',
        index: 4,
        cover: `${mock.httpBase}/slides/quiz-2.png`,
        problem: {
          problemId: 9002,
          problemType: 1,
          options: [{ key: 'A' }, { key: 'B' }],
          limit: 60,
          sendTime: now,
          result: ['B'],
        },
      },
      {
        id: 's5',
        index: 5,
        cover: `${mock.httpBase}/slides/quiz-3.png`,
        problem: {
          problemId: 9003,
          problemType: 1,
          options: [{ key: 'A' }, { key: 'B' }, { key: 'C' }],
          limit: 60,
          sendTime: now,
          result: null,
        },
      },
    ];

    let capturedContextUrls: string[] = [];
    const fakeAi: AiSolver = {
      async solve(input: AiSolveInput): Promise<AiSolveResult> {
        capturedContextUrls = input.contextCoverUrls;
        return {
          payload: { kind: 'choices', choices: ['C'] },
          confidence: 0.95,
          reasoning: '本题第3题直接得出 C',
          provider: 'QWEN',
          keyName: 'QwenKey',
          model: 'Qwen/Qwen2.5-VL-72B-Instruct',
        };
      },
      async testKey() {
        return { ok: true, latencyMs: 10, message: 'ok' };
      },
    };

    const access = await gateway.checkInLesson('changjiang.yuketang.cn', 'sess', {
      id: '300', rawId: 300, classroomId: 'cls-300', courseName: '大学物理',
    });

    const engine = new LessonAutomationEngine({
      userId: 'u1',
      yktAccountId: 'a1',
      domain: 'changjiang.yuketang.cn',
      sessionId: 'sess',
      access,
      gateway,
      aiSolver: fakeAi,
      getRule: async (): Promise<CourseRule> => ({
        ...DEFAULT_COURSE_RULE,
        single: 'SEMI_AUTO',
        contextSlidesCount: 3,
      }),
      getAiKeys: async () => [
        { id: 'k1', name: 'QwenKey', provider: 'QWEN', apiKey: 'sk-test', baseUrl: '', model: 'Qwen/Qwen2.5-VL-72B-Instruct' },
      ],
      recordEvent: async () => {},
      upsertPendingAnswer: async () => 'pending-9003',
      updatePendingStatus: async () => {},
      onSessionExpired: async () => {},
    });

    await engine.handleFrame({ kind: 'hello_snapshot', presentationIds: ['pres-3'], unlockedIds: [] });
    await engine.handleFrame({ kind: 'question_unlocked', problemId: '9003', presentationId: 'pres-3', limitSeconds: 60 });
    await new Promise((r) => setTimeout(r, 80));

    // 第3道连续题必须跳过 quiz-1 / quiz-2，仅附带真正的纯讲义 lecture-1 / lecture-2
    expect(capturedContextUrls).toEqual([
      `${mock.httpBase}/slides/lecture-1.png`,
      `${mock.httpBase}/slides/lecture-2.png`,
    ]);
    engine.dispose();
  });
});
