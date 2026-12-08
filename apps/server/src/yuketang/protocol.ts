import {
  classifyLessonEntryCode,
  classifyValidationMessage,
  VALIDATION_DETAIL_LABELS,
  type YktDomainHost,
} from '@ykt/shared';
import {
  YktLessonEntryError,
  YktNetworkError,
  YktSessionExpiredError,
  type AnswerPayload,
  type RawId,
  type YktActiveLesson,
  type YktCourseItem,
  type YktLessonAccess,
  type YktLessonFrame,
  type YktQuestion,
  type YktSlide,
  type YktUserProfile,
} from './types.js';

function asObj(value: unknown): Record<string, unknown> {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : {};
}

function asArray(value: unknown): unknown[] {
  return Array.isArray(value) ? value : [];
}

function asStr(value: unknown): string {
  if (typeof value === 'string') return value;
  if (typeof value === 'number' && Number.isFinite(value)) return String(value);
  return '';
}

function asNum(value: unknown): number | null {
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  if (typeof value === 'string' && value.trim() !== '') {
    const n = Number(value);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function asRawId(value: unknown): RawId | null {
  if (typeof value === 'string' && value.trim() !== '') return value.trim();
  if (typeof value === 'number' && Number.isFinite(value)) return value;
  return null;
}

export function checkYktEnvelope(root: Record<string, unknown>): Record<string, unknown> {
  const code = asNum(root.code);
  const failed = root.success === false;
  if ((code !== null && code !== 0) || failed) {
    const msg = asStr(root.msg).slice(0, 200);
    if (
      code === 401 ||
      code === 403 ||
      /未登录|登录失效|登录过期|重新登录|not.?logged|session.*expir|\bunauthenticated\b/i.test(msg)
    ) {
      throw new YktSessionExpiredError();
    }
    throw new YktNetworkError(
      `雨课堂暂未接受请求${code !== null ? `（代码 ${code}）` : ''}`,
      undefined,
      code,
    );
  }
  const data = root.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new YktNetworkError('雨课堂返回数据格式异常');
  }
  return data as Record<string, unknown>;
}

export function buildLessonEntryError(
  httpStatus: number,
  root: Record<string, unknown> | null,
  rawId: RawId,
): YktLessonEntryError {
  const code = root ? asNum(root.code) : null;
  const meta = classifyLessonEntryCode(code);
  const detail = root ? classifyValidationMessage(asStr(root.msg)) : null;
  const idIsString = typeof rawId === 'string';
  const parts = [
    `${meta.summary}（HTTP ${httpStatus}${code !== null ? `，代码 ${code}` : ''}）`,
    `编号格式：${idIsString ? '字符串' : '数字'}`,
  ];
  if (detail) {
    parts.push(VALIDATION_DETAIL_LABELS[detail]);
  }
  return new YktLessonEntryError(meta.issue, httpStatus, code, idIsString, detail, parts.join('，'));
}

export function parseUserProfile(
  domain: YktDomainHost,
  sessionId: string,
  root: Record<string, unknown>,
): YktUserProfile {
  const data = checkYktEnvelope(root);
  const yktUserId = asStr(data.id).trim();
  if (!yktUserId) {
    throw new YktNetworkError('登录响应缺少用户编号');
  }
  const displayName = asStr(data.name).trim() || '同学';
  return { yktUserId, displayName, domain, sessionId };
}

export function parseCoursesList(root: Record<string, unknown>): YktCourseItem[] {
  const data = checkYktEnvelope(root);
  const list = asArray(data.list);
  const result: YktCourseItem[] = [];
  for (const itemRaw of list) {
    const item = asObj(itemRaw);
    const classroomId = asStr(item.classroom_id).trim();
    if (!classroomId) continue;
    const courseObj = asObj(item.course);
    const teacherObj = asObj(item.teacher);
    result.push({
      classroomId,
      courseName: asStr(courseObj.name).trim() || '未命名课程',
      classroomName: asStr(item.name).trim(),
      teacherName: asStr(teacherObj.name).trim(),
    });
  }
  return result;
}

export function parseActiveLessons(root: Record<string, unknown>): YktActiveLesson[] {
  const data = checkYktEnvelope(root);
  const list = asArray(data.onLessonClassrooms);
  const lessons: YktActiveLesson[] = [];
  for (const itemRaw of list) {
    const item = asObj(itemRaw);
    const rawId = asRawId(item.lessonId);
    if (rawId === null) continue;
    lessons.push({
      id: String(rawId),
      rawId,
      classroomId: asStr(item.classroomId).trim(),
      courseName: asStr(item.courseName).trim() || '正在上课',
    });
  }
  return lessons;
}

export function buildHelloMessage(userId: string, access: YktLessonAccess): string {
  const parsedUid = /^\d+$/.test(userId) && Number.isSafeInteger(Number(userId)) ? Number(userId) : userId;
  return JSON.stringify({
    op: 'hello',
    userid: parsedUid,
    role: 'student',
    auth: access.lessonToken,
    lessonid: access.lesson.rawId,
  });
}

export function decodeLessonWsFrame(rawText: string, accountName: string): YktLessonFrame[] {
  let root: Record<string, unknown>;
  try {
    const parsed = JSON.parse(rawText);
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) return [];
    root = parsed as Record<string, unknown>;
  } catch {
    return [];
  }

  const op = asStr(root.op);
  const frames: YktLessonFrame[] = [];
  const serverDt = asNum(root.dt) ?? asNum(asObj(root.problem).dt) ?? undefined;
  const unlockedIds = Array.isArray(root.unlockedproblem)
    ? root.unlockedproblem.map((x) => asStr(x).trim()).filter(Boolean)
    : undefined;

  if (op === 'hello') {
    frames.push({ kind: 'connected' });
    const timeline = asArray(root.timeline);
    const presIds = new Set<string>();
    for (const item of timeline) {
      const p = asStr(asObj(item).pres).trim();
      if (p) presIds.add(p);
    }
    const directPres = asStr(root.presentation).trim();
    if (directPres) presIds.add(directPres);
    frames.push({
      kind: 'hello_snapshot',
      presentationIds: Array.from(presIds).slice(0, 64),
      unlockedIds: unlockedIds ?? [],
      serverDt,
    });
  } else if (op === 'unlockproblem') {
    const prob = asObj(root.problem);
    const problemId = asStr(prob.prob).trim() || asStr(prob.sid).trim();
    const presentationId = asStr(prob.pres).trim() || asStr(root.presentation).trim();
    const limitSeconds = asNum(prob.limit) ?? 0;
    if (problemId) {
      frames.push({
        kind: 'question_unlocked',
        problemId,
        presentationId,
        limitSeconds,
        serverDt,
        unlockedIds,
      });
    }
  } else if (
    op === 'presentationupdated' ||
    op === 'presentationcreated' ||
    op === 'showpresentation'
  ) {
    const presentationId = asStr(root.presentation).trim();
    if (presentationId) {
      frames.push({ kind: 'presentation_changed', presentationId });
    }
  } else if (op === 'callpaused') {
    const calledName = asStr(root.name).trim();
    if (calledName && (!accountName || calledName === accountName)) {
      frames.push({ kind: 'called', studentName: calledName });
    }
  } else if (op === 'lessonfinished') {
    frames.push({ kind: 'lesson_finished' });
  }

  return frames;
}

export function parsePresentationSlides(
  root: Record<string, unknown>,
  presentationId: string,
): YktSlide[] {
  const data = checkYktEnvelope(root);
  const rawSlides = asArray(data.slides);
  const slides: YktSlide[] = [];

  rawSlides.forEach((rawSlide, idx) => {
    const slide = asObj(rawSlide);
    const slideId = asStr(slide.id).trim();
    const slideIndex = asNum(slide.index) ?? idx + 1;
    const cover = asStr(slide.cover).trim();
    const prob = slide.problem && typeof slide.problem === 'object' ? asObj(slide.problem) : null;

    let question: YktQuestion | undefined;
    if (prob) {
      const rawId = asRawId(prob.problemId);
      if (rawId !== null) {
        const type = asNum(prob.problemType) ?? 0;
        const options = Array.from(
          new Set(
            asArray(prob.options)
              .map((o) => asStr(asObj(o).key).trim())
              .filter(Boolean),
          ),
        );
        const blanksRaw = asArray(prob.blanks);
        const blanksCount = type === 4 ? Math.max(blanksRaw.length, asNum(prob.blankCount) ?? 1) : 0;
        const maxChoices =
          type === 1
            ? 1
            : type === 3
              ? Math.max(1, Math.min(options.length || 1, asNum(prob.pollingCount) ?? 1))
              : Math.max(1, options.length);

        const bodyText = asStr(prob.body).trim();
        question = {
          id: String(rawId),
          rawId,
          slideId,
          slideIndex,
          presentationId,
          type,
          options,
          maxChoices,
          blanksCount,
          cover,
          limitSeconds: asNum(prob.limit) ?? 0,
          sentAtMs: asNum(prob.sendTime) ?? 0,
          answered: prob.result !== null && prob.result !== undefined,
          bodyText,
        };
      }
    }

    slides.push({
      id: slideId,
      index: slideIndex,
      cover,
      hasProblem: Boolean(question),
      problem: question,
    });
  });

  return slides;
}

export function buildAnswerSubmitBody(
  question: YktQuestion,
  answer: AnswerPayload,
  nowMs: number,
  forceStringId = false,
): Record<string, unknown> {
  const problemId: RawId = forceStringId ? String(question.rawId) : question.rawId;

  let result: unknown;
  if (answer.kind === 'choices') {
    result = answer.choices;
  } else if (answer.kind === 'blanks') {
    const mapped: Record<string, string> = {};
    answer.blanks.forEach((val, idx) => {
      mapped[String(idx + 1)] = val;
    });
    result = mapped;
  } else {
    result = {
      content: answer.text,
      pics: [{ pic: '', thumb: '' }],
    };
  }

  return {
    problemId,
    problemType: question.type,
    dt: nowMs,
    result,
  };
}

export function computeQuestionDeadlineMs(q: YktQuestion, hintDeadlineMs?: number | null): number | null {
  if (q.limitSeconds > 0 && q.sentAtMs > 0) {
    return q.sentAtMs + Math.round(q.limitSeconds * 1000);
  }
  return hintDeadlineMs ?? null;
}
