import {
  assertYktDomain,
  classifyLessonEntryCode,
  classifyValidationMessage,
  VALIDATION_DETAIL_LABELS,
  type LessonEntryIssueCode,
  type ValidationDetailCode,
  type YktDomainHost,
} from '@ykt/shared';
import { isAndroidNative, nativeHttp, YktNative } from './native-bridge';

export type RawId = string | number;

export interface LocalYktProfile {
  yktUserId: string;
  displayName: string;
  domain: YktDomainHost;
  sessionId: string;
}

export interface LocalYktCourse {
  classroomId: string;
  courseName: string;
  classroomName: string;
  teacherName: string;
}

export interface LocalActiveLesson {
  id: string;
  rawId: RawId;
  classroomId: string;
  courseName: string;
}

export interface LocalLessonAccess {
  lesson: LocalActiveLesson;
  lessonToken: string;
  bearer: string | null;
}

export interface LocalQuestion {
  id: string;
  rawId: RawId;
  slideId: string;
  slideIndex: number;
  presentationId: string;
  type: number;
  options: string[];
  maxChoices: number;
  blanksCount: number;
  cover: string;
  limitSeconds: number;
  sentAtMs: number;
  answered: boolean;
  bodyText: string;
}

export interface LocalSlide {
  id: string;
  index: number;
  cover: string;
  problem?: LocalQuestion;
}

export type LocalAnswerPayload =
  | { kind: 'choices'; choices: string[] }
  | { kind: 'blanks'; blanks: string[] }
  | { kind: 'text'; text: string };

export interface LocalFetchedHomework {
  classroomId: string;
  courseName: string;
  hwType: 'QUIZ' | 'EXERCISE';
  hwId: string;
  title: string;
  contentSummary: string;
  deadlineAt: string | null;
  detailUrl: string;
}

export class LocalSessionExpiredError extends Error {
  constructor() {
    super('雨课堂登录已失效，请重新扫码登录');
  }
}

export class LocalLessonEntryError extends Error {
  constructor(
    public readonly issue: LessonEntryIssueCode,
    public readonly httpStatus: number,
    public readonly code: number | null,
    public readonly detail: ValidationDetailCode | null,
    message: string,
  ) {
    super(message);
  }
}

export class LocalActionError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly code: number | null,
    public readonly detail: ValidationDetailCode | null,
    message: string,
  ) {
    super(message);
  }
}

const UA =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

function asObj(v: unknown): Record<string, unknown> {
  return v && typeof v === 'object' && !Array.isArray(v) ? (v as Record<string, unknown>) : {};
}
function asArr(v: unknown): unknown[] {
  return Array.isArray(v) ? v : [];
}
function asStr(v: unknown): string {
  if (typeof v === 'string') return v;
  if (typeof v === 'number' && Number.isFinite(v)) return String(v);
  return '';
}
function asNum(v: unknown): number | null {
  if (typeof v === 'number' && Number.isFinite(v)) return v;
  if (typeof v === 'string' && v.trim()) {
    const n = Number(v);
    if (Number.isFinite(n)) return n;
  }
  return null;
}

function buildHeaders(domain: YktDomainHost, sessionId?: string, bearer?: string | null): Record<string, string> {
  const h: Record<string, string> = {
    Referer: `https://${domain}/`,
    'xt-agent': 'web',
    'User-Agent': UA,
    Accept: 'application/json, text/plain, */*',
  };
  if (sessionId) h.Cookie = `sessionid=${sessionId}`;
  if (bearer) h.Authorization = `Bearer ${bearer}`;
  return h;
}

function checkEnvelope(root: Record<string, unknown>): Record<string, unknown> {
  const code = asNum(root.code);
  const failed = root.success === false;
  if ((code !== null && code !== 0) || failed) {
    const msg = asStr(root.msg).slice(0, 200);
    if (code === 401 || code === 403 || /未登录|登录失效|登录过期|重新登录|unauthenticated/i.test(msg)) {
      throw new LocalSessionExpiredError();
    }
    throw new Error(`雨课堂暂未接受请求${code !== null ? `（代码 ${code}）` : ''}`);
  }
  const data = root.data;
  if (!data || typeof data !== 'object' || Array.isArray(data)) {
    throw new Error('雨课堂返回数据格式异常');
  }
  return data as Record<string, unknown>;
}

async function getJson(
  domain: YktDomainHost,
  path: string,
  sessionId?: string,
  bearer?: string | null,
): Promise<Record<string, unknown>> {
  assertYktDomain(domain);
  const res = await nativeHttp({
    url: `https://${domain}${path}`,
    method: 'GET',
    headers: buildHeaders(domain, sessionId, bearer),
  });
  if (res.status === 401 || res.status === 403) throw new LocalSessionExpiredError();
  if (!res.ok) throw new Error(`雨课堂接口暂不可用（HTTP ${res.status}）`);
  return JSON.parse(res.body || '{}') as Record<string, unknown>;
}

export async function localFetchUserProfile(
  domain: YktDomainHost,
  sessionId: string,
): Promise<LocalYktProfile> {
  const root = await getJson(domain, '/api/v3/user/basic-info', sessionId);
  const data = checkEnvelope(root);
  const yktUserId = asStr(data.id).trim();
  if (!yktUserId) throw new Error('登录返回缺少用户编号');
  return {
    yktUserId,
    displayName: asStr(data.name).trim() || '同学',
    domain,
    sessionId,
  };
}

export async function localExchangeWebLogin(
  domain: YktDomainHost,
  userId: string | number,
  auth: string,
): Promise<string> {
  assertYktDomain(domain);
  const res = await nativeHttp({
    url: `https://${domain}/pc/web_login`,
    method: 'POST',
    headers: {
      ...buildHeaders(domain),
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({ UserID: userId, Auth: auth }),
  });
  if (!res.ok) throw new Error(`会话交换失败（HTTP ${res.status}）`);
  const allCookies = [...(res.setCookies ?? [])];
  if (res.headers['set-cookie']) allCookies.push(res.headers['set-cookie']);
  for (const cookie of allCookies) {
    const m = /(?:^|;\s*)sessionid=([^;\s]+)/i.exec(cookie);
    if (m?.[1]) return m[1];
  }
  throw new Error('服务端未返回登录会话 sessionid');
}

export async function localFetchCourses(
  domain: YktDomainHost,
  sessionId: string,
): Promise<LocalYktCourse[]> {
  const root = await getJson(domain, '/v2/api/web/courses/list?identity=2', sessionId);
  const data = checkEnvelope(root);
  const result: LocalYktCourse[] = [];
  for (const raw of asArr(data.list)) {
    const item = asObj(raw);
    const classroomId = asStr(item.classroom_id).trim();
    if (!classroomId) continue;
    result.push({
      classroomId,
      courseName: asStr(asObj(item.course).name).trim() || '未命名课程',
      classroomName: asStr(item.name).trim(),
      teacherName: asStr(asObj(item.teacher).name).trim(),
    });
  }
  return result;
}

export async function localFetchActiveLessons(
  domain: YktDomainHost,
  sessionId: string,
): Promise<LocalActiveLesson[]> {
  const root = await getJson(domain, '/api/v3/classroom/on-lesson-upcoming-exam', sessionId);
  const data = checkEnvelope(root);
  const lessons: LocalActiveLesson[] = [];
  for (const raw of asArr(data.onLessonClassrooms)) {
    const item = asObj(raw);
    const rawId = item.lessonId;
    if (typeof rawId !== 'string' && typeof rawId !== 'number') continue;
    lessons.push({
      id: String(rawId),
      rawId,
      classroomId: asStr(item.classroomId).trim(),
      courseName: asStr(item.courseName).trim() || '正在上课',
    });
  }
  return lessons;
}

async function doCheckIn(
  domain: YktDomainHost,
  sessionId: string,
  lesson: LocalActiveLesson,
): Promise<LocalLessonAccess> {
  const res = await nativeHttp({
    url: `https://${domain}/api/v3/lesson/checkin`,
    method: 'POST',
    headers: {
      ...buildHeaders(domain, sessionId),
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify({ source: 21, lessonId: lesson.rawId }),
  });

  if (res.status === 401 || res.status === 403) throw new LocalSessionExpiredError();

  let root: Record<string, unknown> | null = null;
  try {
    root = JSON.parse((res.body || '').slice(0, 16_384)) as Record<string, unknown>;
  } catch {
    root = null;
  }

  if (res.status === 400) {
    const code = root ? asNum(root.code) : null;
    const meta = classifyLessonEntryCode(code);
    const detail = root ? classifyValidationMessage(asStr(root.msg)) : null;
    throw new LocalLessonEntryError(
      meta.issue,
      400,
      code,
      detail,
      `${meta.summary}（HTTP 400${code !== null ? `，代码 ${code}` : ''}）`,
    );
  }
  if (!res.ok || !root) throw new Error(`入课请求未被接受（HTTP ${res.status}）`);

  const data = checkEnvelope(root);
  const lessonToken = asStr(data.lessonToken).trim();
  if (!lessonToken) throw new Error('入课响应缺少课堂连接凭据');
  const bearer = res.headers['set-auth']?.trim() || null;
  return { lesson, lessonToken, bearer };
}

export async function localCheckInLesson(
  domain: YktDomainHost,
  sessionId: string,
  lesson: LocalActiveLesson,
): Promise<LocalLessonAccess> {
  try {
    return await doCheckIn(domain, sessionId, lesson);
  } catch (err) {
    if (
      err instanceof LocalLessonEntryError &&
      err.httpStatus === 400 &&
      err.code === 50400 &&
      typeof lesson.rawId === 'number' &&
      (err.detail === null || err.detail === 'STRING_TYPE' || err.detail === 'PARAMETERS')
    ) {
      return doCheckIn(domain, sessionId, { ...lesson, rawId: String(lesson.rawId) });
    }
    throw err;
  }
}

export async function localSubmitDynamicQrCheckIn(
  domain: YktDomainHost,
  sessionId: string,
  canonicalUrl: string,
): Promise<{ ok: boolean; status: number; code: number | null; message: string }> {
  let res = await nativeHttp({
    url: canonicalUrl,
    method: 'GET',
    headers: buildHeaders(domain, sessionId, null),
    followRedirects: false,
  });
  if (res.status === 405) {
    res = await nativeHttp({
      url: canonicalUrl,
      method: 'POST',
      headers: {
        ...buildHeaders(domain, sessionId, null),
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: '{}',
      followRedirects: false,
    });
  }

  if (res.status === 401 || res.status === 403) {
    throw new LocalSessionExpiredError();
  }

  if (res.status >= 300 && res.status < 400) {
    const loc = (res.headers['location'] || '').toLowerCase();
    if (loc.includes('login') || loc.includes('oauth')) {
      throw new LocalSessionExpiredError();
    }
    return {
      ok: true,
      status: res.status,
      code: 0,
      message: '动态二维码已核验跳转，正在接入课堂（最终考勤以雨课堂官方端为准）',
    };
  }

  let root: Record<string, unknown> = {};
  try {
    root = asObj(JSON.parse(res.body || '{}'));
  } catch {
    root = {};
  }
  const code = asNum(root.code);
  const rawMsg = asStr(root.msg);
  if (
    code === 401 ||
    code === 403 ||
    (code === 50000 && /unauthenticated|未登录|失效|过期/i.test(rawMsg))
  ) {
    throw new LocalSessionExpiredError();
  }
  if (res.ok && (code === 0 || root.success === true)) {
    return {
      ok: true,
      status: res.status,
      code: 0,
      message: '动态二维码核验通过，正在接入课堂（最终考勤以雨课堂官方端为准）',
    };
  }

  const expiredHint = /expir|timeout|过期|失效|超时/i.test(rawMsg);
  return {
    ok: false,
    status: res.status,
    code,
    message: expiredHint
      ? `动态二维码已过期（代码 ${code ?? res.status}），请对准大屏刷新后的新二维码重试`
      : `动态二维码未被接受（HTTP ${res.status}${code !== null ? `，代码 ${code}` : ''}），请对准最新二维码重试或改用微信扫一扫`,
  };
}

export async function localFetchPresentation(
  domain: YktDomainHost,
  sessionId: string,
  access: LocalLessonAccess,
  presentationId: string,
): Promise<LocalSlide[]> {
  const root = await getJson(
    domain,
    `/api/v3/lesson/presentation/fetch?presentation_id=${encodeURIComponent(presentationId)}`,
    sessionId,
    access.bearer,
  );
  const data = checkEnvelope(root);
  const slides: LocalSlide[] = [];

  asArr(data.slides).forEach((rawSlide, idx) => {
    const slide = asObj(rawSlide);
    const slideId = asStr(slide.id).trim();
    const slideIndex = asNum(slide.index) ?? idx + 1;
    const cover = asStr(slide.cover).trim();
    const prob = slide.problem && typeof slide.problem === 'object' ? asObj(slide.problem) : null;

    let question: LocalQuestion | undefined;
    if (prob && (typeof prob.problemId === 'string' || typeof prob.problemId === 'number')) {
      const type = asNum(prob.problemType) ?? 0;
      const options = Array.from(
        new Set(
          asArr(prob.options)
            .map((o) => asStr(asObj(o).key).trim())
            .filter(Boolean),
        ),
      );
      const blanksCount = type === 4 ? Math.max(asArr(prob.blanks).length, asNum(prob.blankCount) ?? 1) : 0;
      const maxChoices =
        type === 1
          ? 1
          : type === 3
            ? Math.max(1, Math.min(options.length || 1, asNum(prob.pollingCount) ?? 1))
            : Math.max(1, options.length);
      const bodyText = asStr(prob.body).trim();
      question = {
        id: String(prob.problemId),
        rawId: prob.problemId,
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

    slides.push({ id: slideId, index: slideIndex, cover, problem: question });
  });

  return slides;
}

export async function localSubmitAnswer(
  domain: YktDomainHost,
  sessionId: string,
  access: LocalLessonAccess,
  question: LocalQuestion,
  answer: LocalAnswerPayload,
  forceStringId = false,
): Promise<void> {
  let result: unknown;
  if (answer.kind === 'choices') {
    result = answer.choices;
  } else if (answer.kind === 'blanks') {
    const mapped: Record<string, string> = {};
    answer.blanks.forEach((v, i) => {
      mapped[String(i + 1)] = v;
    });
    result = mapped;
  } else {
    result = { content: answer.text, pics: [{ pic: '', thumb: '' }] };
  }

  const body = {
    problemId: forceStringId ? String(question.rawId) : question.rawId,
    problemType: question.type,
    dt: Date.now(),
    result,
  };

  const res = await nativeHttp({
    url: `https://${domain}/api/v3/lesson/problem/answer`,
    method: 'POST',
    headers: {
      ...buildHeaders(domain, sessionId, access.bearer),
      'Content-Type': 'application/json; charset=utf-8',
    },
    body: JSON.stringify(body),
  });

  if (res.status === 401 || res.status === 403) throw new LocalSessionExpiredError();

  let root: Record<string, unknown> | null = null;
  try {
    root = JSON.parse((res.body || '').slice(0, 16_384)) as Record<string, unknown>;
  } catch {
    root = null;
  }
  const code = root ? asNum(root.code) : null;
  const detail = root ? classifyValidationMessage(asStr(root.msg)) : null;

  if (!res.ok || code !== 0) {
    throw new LocalActionError(
      res.status,
      code,
      detail,
      `答题提交未确认（HTTP ${res.status}${code !== null ? `，代码 ${code}` : ''}${detail ? `，${VALIDATION_DETAIL_LABELS[detail]}` : ''}）`,
    );
  }
}

function parseTs(v: unknown): string | null {
  const n = asNum(v);
  if (n && n > 0) {
    const ms = n < 1e12 ? n * 1000 : n;
    return new Date(ms).toISOString();
  }
  if (typeof v === 'string' && v.trim()) {
    const parsed = Date.parse(v);
    if (!Number.isNaN(parsed)) return new Date(parsed).toISOString();
  }
  return null;
}

export async function localFetchCourseHomeworks(
  domain: YktDomainHost,
  sessionId: string,
  course: LocalYktCourse,
): Promise<LocalFetchedHomework[]> {
  const found = new Map<string, LocalFetchedHomework & { leafId: string; skuId: string }>();

  for (let page = 0; page < 10; page += 1) {
    const root = await getJson(
      domain,
      `/v2/api/web/logs/learn/${encodeURIComponent(course.classroomId)}?actype=-1&page=${page}&offset=20&sort=-1`,
      sessionId,
    );
    const data = checkEnvelope(root);
    const acts = asArr(data.activities);
    for (const raw of acts) {
      const act = asObj(raw);
      const t = Number(act.type);
      if (t !== 4 && t !== 19) continue;
      const hwType: 'QUIZ' | 'EXERCISE' = t === 4 ? 'QUIZ' : 'EXERCISE';
      const hwId = asStr(act.courseware_id).trim() || asStr(act.id).trim();
      if (!hwId) continue;
      const key = `${hwType}:${hwId}`;
      if (!found.has(key)) {
        found.set(key, {
          classroomId: course.classroomId,
          courseName: course.courseName,
          hwType,
          hwId,
          leafId: asStr(act.courseware_id).trim() || asStr(act.leaf_id).trim(),
          skuId: asStr(act.sku_id).trim(),
          title: asStr(act.title).trim() || (hwType === 'QUIZ' ? '普通作业' : '新版练习'),
          contentSummary: '',
          deadlineAt: parseTs(act.deadline ?? act.end_time),
          detailUrl: `https://${domain}/v2/web/studentLog/${encodeURIComponent(course.classroomId)}`,
        });
      }
    }
    if (acts.length < 20) break;
  }

  const out: LocalFetchedHomework[] = [];
  for (const item of found.values()) {
    try {
      if (item.hwType === 'QUIZ') {
        const root = await getJson(
          domain,
          `/v2/api/web/quiz/quiz_info?classroom_id=${encodeURIComponent(item.classroomId)}&quiz_id=${encodeURIComponent(item.hwId)}`,
          sessionId,
        );
        const data = checkEnvelope(root);
        const quiz = asObj(data.quiz ?? data);
        const count = Number(quiz.problem_count ?? quiz.count ?? 0);
        const desc = asStr(quiz.description ?? quiz.intro).replace(/<[^>]+>/g, ' ').trim();
        out.push({
          ...item,
          title: asStr(quiz.title).trim() || item.title,
          deadlineAt: parseTs(quiz.deadline ?? quiz.end_time) ?? item.deadlineAt,
          contentSummary: [count > 0 ? `共 ${count} 题` : '', desc.slice(0, 500)].filter(Boolean).join('；') || '普通作业（详情请前往官方端查看）',
        });
      } else {
        const leafRoot = await getJson(
          domain,
          `/mooc-api/v1/lms/learn/leaf_info/${encodeURIComponent(item.classroomId)}/${encodeURIComponent(item.leafId)}/`,
          sessionId,
        );
        const leafData = checkEnvelope(leafRoot);
        const info = asObj(leafData.content_info);
        const exId = asStr(info.leaf_type_id).trim();
        const skuId = asStr(leafData.sku_id).trim() || item.skuId;
        let summary = '新版练习（请前往官方端查看完整题目与附件）';
        if (exId && skuId) {
          const exRoot = await getJson(
            domain,
            `/mooc-api/v1/lms/exercise/get_exercise_list/${encodeURIComponent(exId)}/${encodeURIComponent(skuId)}/`,
            sessionId,
          );
          const probs = asArr(checkEnvelope(exRoot).problems);
          const excerpts = probs
            .slice(0, 8)
            .map((p, idx) => {
              const body = asStr(asObj(asObj(p).content).Body ?? asObj(asObj(p).content).body)
                .replace(/<[^>]+>/g, ' ')
                .trim();
              return body ? `${idx + 1}. ${body.slice(0, 100)}` : '';
            })
            .filter(Boolean);
          summary = `共 ${probs.length} 题${excerpts.length ? `：${excerpts.join(' | ')}` : ''}`.slice(0, 900);
        }
        out.push({
          ...item,
          title: asStr(leafData.name).trim() || item.title,
          deadlineAt: parseTs(info.score_deadline ?? leafData.deadline) ?? item.deadlineAt,
          contentSummary: summary,
        });
      }
    } catch {
      out.push({
        ...item,
        contentSummary: item.contentSummary || '（暂无法读取完整详情，请前往雨课堂官方端查看）',
      });
    }
  }
  return out;
}

/** 统一封装原生 OkHttp WebSocket（安卓支持 Cookie/Bearer 头）与浏览器 WebSocket */
export function openNativeWebSocket(options: {
  url: string;
  headers?: Record<string, string>;
  onOpen: () => void;
  onMessage: (text: string) => void;
  onError: (msg: string) => void;
  onClose: (code: number) => void;
}): { send: (text: string) => void; close: () => void } {
  const id = `ws_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`;

  if (isAndroidNative()) {
    let closed = false;
    const handles: Array<{ remove: () => Promise<void> }> = [];
    const cleanup = () => {
      for (const h of handles) void h.remove();
      handles.length = 0;
    };

    void (async () => {
      handles.push(
        await YktNative.addListener('wsOpen', (ev) => {
          if (ev.id === id && !closed) options.onOpen();
        }),
        await YktNative.addListener('wsMessage', (ev) => {
          if (ev.id === id && !closed) options.onMessage(ev.text);
        }),
        await YktNative.addListener('wsError', (ev) => {
          if (ev.id === id && !closed) {
            cleanup();
            options.onError(ev.message || 'WebSocket 连接失败');
          }
        }),
        await YktNative.addListener('wsClose', (ev) => {
          if (ev.id === id && !closed) {
            cleanup();
            options.onClose(ev.code);
          }
        }),
      );
      if (!closed) {
        await YktNative.wsConnect({ id, url: options.url, headers: options.headers ?? {} });
      }
    })();

    return {
      send(text: string) {
        if (!closed) void YktNative.wsSend({ id, text }).catch(() => {});
      },
      close() {
        closed = true;
        cleanup();
        void YktNative.wsClose({ id }).catch(() => {});
      },
    };
  }

  // 浏览器降级
  const ws = new WebSocket(options.url);
  ws.onopen = () => options.onOpen();
  ws.onmessage = (ev) => options.onMessage(String(ev.data));
  ws.onerror = () => options.onError('WebSocket 连接失败');
  ws.onclose = (ev) => options.onClose(ev.code);
  return {
    send(text: string) {
      if (ws.readyState === WebSocket.OPEN) ws.send(text);
    },
    close() {
      ws.close(1000, 'closed');
    },
  };
}
