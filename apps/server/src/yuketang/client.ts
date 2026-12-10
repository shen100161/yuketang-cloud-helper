import { assertYktDomain, classifyValidationMessage, VALIDATION_DETAIL_LABELS, type YktDomainHost } from '@ykt/shared';
import WebSocket from 'ws';
import {
  buildAnswerSubmitBody,
  buildHelloMessage,
  buildLessonEntryError,
  checkYktEnvelope,
  decodeLessonWsFrame,
  parseActiveLessons,
  parseCoursesList,
  parsePresentationSlides,
  parseUserProfile,
} from './protocol.js';
import {
  YktActionError,
  YktLessonEntryError,
  YktNetworkError,
  YktSessionExpiredError,
  type AnswerPayload,
  type YktActiveLesson,
  type YktCourseItem,
  type YktLessonAccess,
  type YktLessonFrame,
  type YktQuestion,
  type YktSlide,
  type YktUserProfile,
} from './types.js';

const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36';

export interface YuketangGateway {
  fetchUserProfile(domain: YktDomainHost, sessionId: string): Promise<YktUserProfile>;
  fetchCourses(domain: YktDomainHost, sessionId: string): Promise<YktCourseItem[]>;
  fetchActiveLessons(domain: YktDomainHost, sessionId: string): Promise<YktActiveLesson[]>;
  checkInLesson(domain: YktDomainHost, sessionId: string, lesson: YktActiveLesson): Promise<YktLessonAccess>;
  fetchPresentation(domain: YktDomainHost, sessionId: string, access: YktLessonAccess, presentationId: string): Promise<YktSlide[]>;
  submitAnswer(
    domain: YktDomainHost,
    sessionId: string,
    access: YktLessonAccess,
    question: YktQuestion,
    answer: AnswerPayload,
    nowMs: number,
    forceStringId?: boolean,
  ): Promise<void>;
  submitDynamicQrCheckIn?(
    domain: YktDomainHost,
    sessionId: string,
    pathAndQuery: string,
  ): Promise<{ ok: boolean; status: number; code: number | null; message: string }>;
  fetchJsonRaw(domain: YktDomainHost, sessionId: string, pathAndQuery: string): Promise<Record<string, unknown>>;
  connectLessonWs(
    domain: YktDomainHost,
    sessionId: string,
    userId: string,
    accountName: string,
    access: YktLessonAccess,
    handlers: {
      onFrame: (frame: YktLessonFrame) => void;
      onError: (err: Error) => void;
      onClose: (code: number) => void;
    },
  ): { close: () => void };
}

export interface YuketangClientOptions {
  /** 测试专用：将域名重定向到本地 Mock HTTP/WS 地址 */
  endpointResolver?: (domain: YktDomainHost) => { httpBase: string; wsBase: string };
  timeoutMs?: number;
  handshakeTimeoutMs?: number;
}

export class YuketangHttpClient implements YuketangGateway {
  private readonly timeoutMs: number;
  private readonly handshakeTimeoutMs: number;
  private readonly endpointResolver?: (domain: YktDomainHost) => { httpBase: string; wsBase: string };

  constructor(options: YuketangClientOptions = {}) {
    this.timeoutMs = options.timeoutMs ?? 18_000;
    this.handshakeTimeoutMs = options.handshakeTimeoutMs ?? 15_000;
    this.endpointResolver = options.endpointResolver;
  }

  resolveHttpUrl(domain: YktDomainHost, pathAndQuery: string): string {
    assertYktDomain(domain);
    const base = this.endpointResolver ? this.endpointResolver(domain).httpBase : `https://${domain}`;
    return new URL(pathAndQuery, base.endsWith('/') ? base : `${base}/`).toString();
  }

  resolveWsUrl(domain: YktDomainHost, pathAndQuery: string): string {
    assertYktDomain(domain);
    const base = this.endpointResolver ? this.endpointResolver(domain).wsBase : `wss://${domain}`;
    return new URL(pathAndQuery, base.endsWith('/') ? base : `${base}/`).toString();
  }

  private headers(domain: YktDomainHost, sessionId?: string, bearer?: string | null): Record<string, string> {
    const h: Record<string, string> = {
      Referer: `https://${domain}/`,
      'xt-agent': 'web',
      'User-Agent': USER_AGENT,
      Accept: 'application/json, text/plain, */*',
    };
    if (sessionId) h.Cookie = `sessionid=${sessionId}`;
    if (bearer) h.Authorization = `Bearer ${bearer}`;
    return h;
  }

  private async readBoundedJson(res: Response, maxBytes = 16_384): Promise<Record<string, unknown> | null> {
    try {
      const text = (await res.text()).slice(0, maxBytes);
      const parsed = JSON.parse(text);
      return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
        ? (parsed as Record<string, unknown>)
        : null;
    } catch {
      return null;
    }
  }

  async fetchJsonRaw(
    domain: YktDomainHost,
    sessionId: string,
    pathAndQuery: string,
    bearer?: string | null,
  ): Promise<Record<string, unknown>> {
    const res = await fetch(this.resolveHttpUrl(domain, pathAndQuery), {
      method: 'GET',
      headers: this.headers(domain, sessionId, bearer),
      redirect: 'manual',
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (res.status === 401 || res.status === 403) {
      throw new YktSessionExpiredError();
    }
    if (res.status === 429) {
      throw new YktNetworkError('请求较频繁，系统将自动退避重试', 429);
    }
    if (!res.ok) {
      throw new YktNetworkError(`雨课堂接口暂不可用（HTTP ${res.status}）`, res.status);
    }

    const parsed = (await res.json()) as unknown;
    if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
      throw new YktNetworkError('雨课堂返回了非对象数据');
    }
    return parsed as Record<string, unknown>;
  }

  async fetchUserProfile(domain: YktDomainHost, sessionId: string): Promise<YktUserProfile> {
    const root = await this.fetchJsonRaw(domain, sessionId, '/api/v3/user/basic-info');
    return parseUserProfile(domain, sessionId, root);
  }

  async fetchCourses(domain: YktDomainHost, sessionId: string): Promise<YktCourseItem[]> {
    const root = await this.fetchJsonRaw(domain, sessionId, '/v2/api/web/courses/list?identity=2');
    return parseCoursesList(root);
  }

  async fetchActiveLessons(domain: YktDomainHost, sessionId: string): Promise<YktActiveLesson[]> {
    const root = await this.fetchJsonRaw(domain, sessionId, '/api/v3/classroom/on-lesson-upcoming-exam');
    return parseActiveLessons(root);
  }

  async checkInLesson(
    domain: YktDomainHost,
    sessionId: string,
    lesson: YktActiveLesson,
  ): Promise<YktLessonAccess> {
    try {
      return await this.doCheckIn(domain, sessionId, lesson);
    } catch (err) {
      if (
        err instanceof YktLessonEntryError &&
        err.httpStatus === 400 &&
        err.code === 50400 &&
        typeof lesson.rawId === 'number' &&
        (err.detail === null || err.detail === 'STRING_TYPE' || err.detail === 'PARAMETERS')
      ) {
        const stringLesson: YktActiveLesson = { ...lesson, rawId: String(lesson.rawId) };
        return await this.doCheckIn(domain, sessionId, stringLesson);
      }
      throw err;
    }
  }

  private async doCheckIn(
    domain: YktDomainHost,
    sessionId: string,
    lesson: YktActiveLesson,
  ): Promise<YktLessonAccess> {
    const res = await fetch(this.resolveHttpUrl(domain, '/api/v3/lesson/checkin'), {
      method: 'POST',
      headers: {
        ...this.headers(domain, sessionId),
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({ source: 21, lessonId: lesson.rawId }),
      redirect: 'manual',
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (res.status === 401 || res.status === 403) {
      throw new YktSessionExpiredError();
    }
    if (res.status === 400) {
      const root = await this.readBoundedJson(res, 16_384);
      if (root) {
        try {
          checkYktEnvelope(root);
        } catch (err) {
          if (err instanceof YktSessionExpiredError) throw err;
        }
      }
      throw buildLessonEntryError(400, root, lesson.rawId);
    }
    if (!res.ok) {
      throw new YktNetworkError(`入课请求未被接受（HTTP ${res.status}）`, res.status);
    }

    const root = (await res.json()) as Record<string, unknown>;
    let data: Record<string, unknown>;
    try {
      data = checkYktEnvelope(root);
    } catch (err) {
      if (err instanceof YktSessionExpiredError) throw err;
      throw buildLessonEntryError(res.status, root, lesson.rawId);
    }

    const lessonToken = typeof data.lessonToken === 'string' ? data.lessonToken.trim() : '';
    if (!lessonToken) {
      throw new YktNetworkError('入课响应缺少课堂连接凭据');
    }

    const bearer = res.headers.get('set-auth') ?? res.headers.get('Set-Auth');
    return {
      lesson,
      lessonToken,
      bearer: bearer?.trim() || null,
    };
  }

  async fetchPresentation(
    domain: YktDomainHost,
    sessionId: string,
    access: YktLessonAccess,
    presentationId: string,
  ): Promise<YktSlide[]> {
    const path = `/api/v3/lesson/presentation/fetch?presentation_id=${encodeURIComponent(presentationId)}`;
    const root = await this.fetchJsonRaw(domain, sessionId, path, access.bearer);
    return parsePresentationSlides(root, presentationId);
  }

  async submitAnswer(
    domain: YktDomainHost,
    sessionId: string,
    access: YktLessonAccess,
    question: YktQuestion,
    answer: AnswerPayload,
    nowMs: number,
    forceStringId = false,
  ): Promise<void> {
    const payload = buildAnswerSubmitBody(question, answer, nowMs, forceStringId);
    const res = await fetch(this.resolveHttpUrl(domain, '/api/v3/lesson/problem/answer'), {
      method: 'POST',
      headers: {
        ...this.headers(domain, sessionId, access.bearer),
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify(payload),
      redirect: 'manual',
      signal: AbortSignal.timeout(Math.min(this.timeoutMs, 8_000)),
    });

    if (res.status === 401 || res.status === 403) {
      throw new YktSessionExpiredError();
    }

    const root = res.ok
      ? ((await res.json().catch(() => null)) as Record<string, unknown> | null)
      : await this.readBoundedJson(res, 16_384);

    const code = typeof root?.code === 'number' ? root.code : null;
    const msg = typeof root?.msg === 'string' ? root.msg : '';
    const detail = classifyValidationMessage(msg);

    if (root) {
      try {
        checkYktEnvelope(root);
      } catch (err) {
        if (err instanceof YktSessionExpiredError) throw err;
        throw new YktActionError(
          res.status,
          code,
          detail,
          `答题提交未被接受（HTTP ${res.status}${code !== null ? `，代码 ${code}` : ''}${detail ? `，${VALIDATION_DETAIL_LABELS[detail]}` : ''}）`,
        );
      }
    }

    if (!res.ok || code !== 0) {
      throw new YktActionError(
        res.status,
        code,
        detail,
        `答题提交未确认（HTTP ${res.status}${code !== null ? `，代码 ${code}` : ''}）`,
      );
    }
  }

  async exchangeWebLogin(domain: YktDomainHost, userId: string | number, auth: string): Promise<string> {
    const res = await fetch(this.resolveHttpUrl(domain, '/pc/web_login'), {
      method: 'POST',
      headers: {
        ...this.headers(domain),
        'Content-Type': 'application/json; charset=utf-8',
      },
      body: JSON.stringify({ UserID: userId, Auth: auth }),
      redirect: 'manual',
      signal: AbortSignal.timeout(this.timeoutMs),
    });

    if (!res.ok) {
      throw new YktNetworkError(`会话交换失败（HTTP ${res.status}）`, res.status);
    }

    const setCookies =
      typeof res.headers.getSetCookie === 'function'
        ? res.headers.getSetCookie()
        : [res.headers.get('set-cookie') ?? ''];

    for (const cookie of setCookies) {
      const match = /(?:^|;\s*)sessionid=([^;\s]+)/i.exec(cookie);
      if (match?.[1]) {
        return match[1];
      }
    }
    throw new YktNetworkError('服务端未返回登录会话 sessionid');
  }

  connectLessonWs(
    domain: YktDomainHost,
    sessionId: string,
    userId: string,
    accountName: string,
    access: YktLessonAccess,
    handlers: {
      onFrame: (frame: YktLessonFrame) => void;
      onError: (err: Error) => void;
      onClose: (code: number) => void;
    },
  ): { close: () => void } {
    const ws = new WebSocket(this.resolveWsUrl(domain, '/wsapp/'), {
      headers: this.headers(domain, sessionId, access.bearer),
      handshakeTimeout: this.handshakeTimeoutMs,
    });

    let confirmed = false;
    let closedByCaller = false;
    const handshakeTimer = setTimeout(() => {
      if (!confirmed && !closedByCaller) {
        handlers.onError(new YktNetworkError('课堂消息连接握手超时'));
        ws.terminate();
      }
    }, this.handshakeTimeoutMs);

    const pingTimer = setInterval(() => {
      if (ws.readyState === WebSocket.OPEN) {
        ws.ping();
      }
    }, 30_000);

    const cleanup = () => {
      clearTimeout(handshakeTimer);
      clearInterval(pingTimer);
    };

    ws.on('open', () => {
      ws.send(buildHelloMessage(userId, access));
    });

    ws.on('message', (raw) => {
      const text = typeof raw === 'string' ? raw : raw.toString('utf8');
      const frames = decodeLessonWsFrame(text, accountName);
      if (frames.length > 0 && !confirmed) {
        confirmed = true;
        clearTimeout(handshakeTimer);
        handlers.onFrame({ kind: 'connected' });
      }
      for (const frame of frames) {
        if (frame.kind === 'connected') continue;
        handlers.onFrame(frame);
        if (frame.kind === 'lesson_finished') {
          closedByCaller = true;
          cleanup();
          ws.close(1000, 'lesson_finished');
        }
      }
    });

    ws.on('error', (err) => {
      cleanup();
      if (!closedByCaller) {
        handlers.onError(err instanceof Error ? err : new Error('课堂 WebSocket 连接异常'));
      }
    });

    ws.on('close', (code) => {
      cleanup();
      if (!closedByCaller) {
        handlers.onClose(code);
      }
    });

    return {
      close() {
        closedByCaller = true;
        cleanup();
        if (ws.readyState === WebSocket.OPEN || ws.readyState === WebSocket.CONNECTING) {
          ws.close(1000, 'caller_closed');
        }
      },
    };
  }

  async submitDynamicQrCheckIn(
    domain: YktDomainHost,
    sessionId: string,
    pathAndQuery: string,
  ): Promise<{ ok: boolean; status: number; code: number | null; message: string }> {
    const safeDomain = assertYktDomain(domain);
    const url = this.resolveHttpUrl(safeDomain, pathAndQuery);

    const callMethod = async (method: 'GET' | 'POST') =>
      fetch(url, {
        method,
        headers: {
          ...this.headers(safeDomain, sessionId, null),
          ...(method === 'POST' ? { 'Content-Type': 'application/json; charset=utf-8' } : {}),
        },
        ...(method === 'POST' ? { body: '{}' } : {}),
        redirect: 'manual',
        signal: AbortSignal.timeout(Math.min(this.timeoutMs, 8_000)),
      });

    let res = await callMethod('GET');
    if (res.status === 405) {
      res = await callMethod('POST');
    }

    if (res.status === 401 || res.status === 403) {
      throw new YktSessionExpiredError();
    }

    // 若官方接口直接 30x 跳转到课堂学生页，视为核验通过
    if (res.status >= 300 && res.status < 400) {
      const loc = (res.headers.get('location') || '').toLowerCase();
      if (loc.includes('login') || loc.includes('oauth')) {
        throw new YktSessionExpiredError();
      }
      return {
        ok: true,
        status: res.status,
        code: 0,
        message: '动态二维码已核验跳转，正在接入课堂（最终考勤以雨课堂官方端为准）',
      };
    }

    const root = await this.readBoundedJson(res, 16_384);
    const code = typeof root?.code === 'number' ? root.code : null;
    const rawMsg = typeof root?.msg === 'string' ? root.msg : '';

    if (
      code === 401 ||
      code === 403 ||
      (code === 50000 && /unauthenticated|未登录|失效|过期/i.test(rawMsg))
    ) {
      throw new YktSessionExpiredError();
    }

    if (res.ok && (code === 0 || root?.success === true)) {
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
}
