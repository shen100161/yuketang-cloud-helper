import {
  parseDynamicQrCheckInUrl,
  type CourseRule,
  type NotificationPrefs,
  type PushChannelsConfig,
  type YktDomainHost,
} from '@ykt/shared';
import { localTestAiKey } from './ai-solver';
import { localFetchCourseHistoryCoursewares } from './courseware';
import { localMonitorEngine } from './local-engine';
import { localStore, maskLocalSecret, type LocalAiKey } from './store';
import {
  LocalSessionExpiredError,
  localFetchCourses,
  localFetchUserProfile,
  localSubmitDynamicQrCheckIn,
  type LocalAnswerPayload,
} from './ykt-protocol';

/**
 * 纯手机本地模式路由层：
 * 拦截所有 /api/* 调用并在设备本地执行，无需任何外部后端服务器。
 */
export async function handleLocalApiRequest<T>(
  pathWithQuery: string,
  options: { method?: string; body?: unknown } = {},
): Promise<T> {
  const method = (options.method ?? 'GET').toUpperCase();
  const path = pathWithQuery.split('?')[0] ?? pathWithQuery;
  const body = (options.body ?? {}) as Record<string, unknown>;
  const state = localStore.get();

  if (path === '/api/system/public') {
    return {
      allowRegister: false,
      requireInviteCode: false,
      announcement: '',
      vapidPublicKey: null,
    } as T;
  }

  if (path === '/api/auth/me') {
    return {
      id: 'local-device',
      email: '手机本地独立模式',
      role: 'USER',
      membershipExpiresAt: null,
      membershipActive: true,
      maxYktAccounts: 99,
      maxConcurrentLessons: 10,
    } as T;
  }

  if (path === '/api/overview') {
    return {
      membership: {
        active: true,
        expiresAt: null,
        maxYktAccounts: 99,
        usedYktAccounts: state.accounts.length,
        maxConcurrentLessons: 10,
      },
      activeLessons: localMonitorEngine.getActiveLessons(),
      pendingAnswers: state.pendingAnswers.filter((p) => p.status === 'PENDING'),
      recentEvents: state.events.slice(0, 20),
      upcomingHomeworksCount: state.homeworks.filter(
        (h) => !h.deadlineAt || Date.parse(h.deadlineAt) > Date.now(),
      ).length,
    } as T;
  }

  if (path === '/api/events') {
    return { events: state.events.slice(0, 100) } as T;
  }

  if (path === '/api/pending-answers') {
    return { items: state.pendingAnswers.filter((p) => p.status === 'PENDING') } as T;
  }

  const submitMatch = path.match(/^\/api\/pending-answers\/([^/]+)\/submit$/);
  if (submitMatch && method === 'POST') {
    let override: LocalAnswerPayload | undefined;
    if (Array.isArray(body.choices) && body.choices.length > 0) {
      override = { kind: 'choices', choices: body.choices.map(String) };
    } else if (Array.isArray(body.blanks) && body.blanks.length > 0) {
      override = { kind: 'blanks', blanks: body.blanks.map(String) };
    } else if (typeof body.text === 'string' && body.text.trim()) {
      override = { kind: 'text', text: body.text.trim() };
    }
    return (await localMonitorEngine.confirmPending(submitMatch[1]!, override)) as T;
  }

  const skipMatch = path.match(/^\/api\/pending-answers\/([^/]+)\/skip$/);
  if (skipMatch && method === 'POST') {
    localMonitorEngine.skipPending(skipMatch[1]!);
    return { ok: true } as T;
  }

  if (path === '/api/homeworks' && method === 'GET') {
    return { homeworks: state.homeworks } as T;
  }

  if (path === '/api/homeworks/sync' && method === 'POST') {
    const res = await localMonitorEngine.syncAllHomeworks();
    return { ok: true, ...res } as T;
  }

  // ---------- 雨课堂账号与课程 ----------
  if (path === '/api/ykt/accounts' && method === 'GET') {
    return {
      accounts: state.accounts.map((a) => ({
        id: a.id,
        domain: a.domain,
        yktUserId: a.yktUserId,
        displayName: a.displayName,
        sessionStatus: a.sessionStatus,
        monitorEnabled: a.monitorEnabled,
        pollIntervalSec: a.pollIntervalSec,
        lastPollAt: a.lastPollAt,
        lastError: a.lastError,
      })),
    } as T;
  }

  if (path === '/api/ykt/qr-login/start' && method === 'POST') {
    return localMonitorEngine.startQrLogin(body.domain as YktDomainHost) as T;
  }

  const qrTaskMatch = path.match(/^\/api\/ykt\/qr-login\/([^/]+)$/);
  if (qrTaskMatch) {
    if (method === 'GET') {
      const t = localMonitorEngine.getQrTask(qrTaskMatch[1]!);
      if (!t) throw new Error('扫码任务不存在');
      return t as T;
    }
    if (method === 'DELETE') {
      localMonitorEngine.cancelQrLogin(qrTaskMatch[1]!);
      return { ok: true } as T;
    }
  }

  if (path === '/api/ykt/accounts/import-session' && method === 'POST') {
    const profile = await localFetchUserProfile(
      body.domain as YktDomainHost,
      String(body.sessionId ?? '').trim(),
    );
    const saved = localMonitorEngine.upsertAccount(profile);
    return {
      id: saved.id,
      displayName: saved.displayName,
      domain: saved.domain,
      yktUserId: saved.yktUserId,
    } as T;
  }

  const accMatch = path.match(/^\/api\/ykt\/accounts\/([^/]+)$/);
  if (accMatch) {
    const accId = accMatch[1]!;
    if (method === 'PATCH') {
      localStore.update((s) => {
        const target = s.accounts.find((a) => a.id === accId);
        if (!target) throw new Error('账号不存在');
        if (typeof body.monitorEnabled === 'boolean') target.monitorEnabled = body.monitorEnabled;
        if (typeof body.pollIntervalSec === 'number') target.pollIntervalSec = Math.max(15, body.pollIntervalSec);
      });
      return { ok: true } as T;
    }
    if (method === 'DELETE') {
      localStore.update((s) => {
        s.accounts = s.accounts.filter((a) => a.id !== accId);
        s.courses = s.courses.filter((c) => c.yktAccountId !== accId);
      });
      return { ok: true } as T;
    }
  }

  const coursesGetMatch = path.match(/^\/api\/ykt\/accounts\/([^/]+)\/courses$/);
  if (coursesGetMatch && method === 'GET') {
    return {
      courses: state.courses.filter((c) => c.yktAccountId === coursesGetMatch[1]),
    } as T;
  }

  const coursesSyncMatch = path.match(/^\/api\/ykt\/accounts\/([^/]+)\/courses\/sync$/);
  if (coursesSyncMatch && method === 'POST') {
    const acc = state.accounts.find((a) => a.id === coursesSyncMatch[1]);
    if (!acc) throw new Error('账号不存在');
    const fetched = await localFetchCourses(acc.domain, acc.sessionId);
    localStore.update((s) => {
      const existingSelected = new Map(
        s.courses.filter((c) => c.yktAccountId === acc.id).map((c) => [c.classroomId, c.selected]),
      );
      const others = s.courses.filter((c) => c.yktAccountId !== acc.id);
      const next = fetched.map((f) => ({
        id: `c_${acc.id}_${f.classroomId}`,
        yktAccountId: acc.id,
        classroomId: f.classroomId,
        courseName: f.courseName,
        classroomName: f.classroomName,
        teacherName: f.teacherName,
        selected: existingSelected.has(f.classroomId) ? existingSelected.get(f.classroomId)! : true,
      }));
      s.courses = [...others, ...next];
    });
    return {
      courses: localStore.get().courses.filter((c) => c.yktAccountId === acc.id),
    } as T;
  }

  const coursesSelMatch = path.match(/^\/api\/ykt\/accounts\/([^/]+)\/courses\/selection$/);
  if (coursesSelMatch && method === 'PUT') {
    const set = new Set(Array.isArray(body.selectedClassroomIds) ? body.selectedClassroomIds.map(String) : []);
    localStore.update((s) => {
      for (const c of s.courses) {
        if (c.yktAccountId === coursesSelMatch[1]) {
          c.selected = set.has(c.classroomId);
        }
      }
    });
    return { ok: true, selectedCount: set.size } as T;
  }

  if (path === '/api/ykt/dynamic-qr-checkin' && method === 'POST') {
    const qrUrl = String(body.qrUrl ?? '').trim();
    const yktAccountId = typeof body.yktAccountId === 'string' ? body.yktAccountId.trim() : '';
    const parsed = parseDynamicQrCheckInUrl(qrUrl);
    if (!parsed.ok) throw new Error(parsed.error);

    const target = yktAccountId
      ? state.accounts.find((a) => a.id === yktAccountId)
      : state.accounts.find((a) => a.domain === parsed.value.domain && a.sessionStatus === 'VALID') ??
        state.accounts.find((a) => a.domain === parsed.value.domain);

    if (!target) {
      throw new Error(`未找到站点 ${parsed.value.domain} 的已绑定雨课堂账号，请先在「课程」页绑定`);
    }
    if (target.domain !== parsed.value.domain) {
      throw new Error(`二维码站点（${parsed.value.domain}）与所选账号站点（${target.domain}）不一致`);
    }
    if (target.sessionStatus !== 'VALID') {
      throw new Error('该雨课堂账号登录已失效，请先重新扫码绑定账号');
    }

    try {
      const result = await localSubmitDynamicQrCheckIn(
        parsed.value.domain,
        target.sessionId,
        parsed.value.canonicalUrl,
      );
      if (result.ok) {
        localStore.appendEvent('SIGN_IN', `现场动态扫码已核验（${target.displayName}），正在接入课堂`);
        void localMonitorEngine.retryNow(target.id);
      }
      return {
        ...result,
        accountId: target.id,
        accountName: target.displayName,
        domain: target.domain,
      } as T;
    } catch (err) {
      if (err instanceof LocalSessionExpiredError) {
        localStore.update((s) => {
          const item = s.accounts.find((a) => a.id === target.id);
          if (item) {
            item.sessionStatus = 'EXPIRED';
            item.lastError = '动态扫码时检测到雨课堂登录失效';
          }
        });
        throw new Error('雨课堂登录已失效，请重新扫码绑定账号');
      }
      throw err;
    }
  }

  if (path === '/api/ykt/retry-lessons' && method === 'POST') {
    const yktAccountId = typeof body.yktAccountId === 'string' ? body.yktAccountId.trim() : undefined;
    const res = await localMonitorEngine.retryNow(yktAccountId || undefined);
    return { ok: true, ...res } as T;
  }

  if (path === '/api/coursewares' && method === 'GET') {
    return { items: state.coursewares } as T;
  }

  if (path === '/api/coursewares/sync' && method === 'POST') {
    const filterAccountId = typeof body.yktAccountId === 'string' ? body.yktAccountId.trim() : '';
    const filterClassroomId = typeof body.classroomId === 'string' ? body.classroomId.trim() : '';
    let syncedCount = 0;
    let skippedRestricted = 0;

    for (const acc of state.accounts) {
      if (acc.sessionStatus !== 'VALID') continue;
      if (filterAccountId && acc.id !== filterAccountId) continue;
      const accCourses = state.courses.filter(
        (c) =>
          c.yktAccountId === acc.id &&
          (filterClassroomId ? c.classroomId === filterClassroomId : c.selected),
      );
      for (const course of accCourses) {
        try {
          const res = await localFetchCourseHistoryCoursewares(acc.domain, acc.sessionId, acc.id, course);
          skippedRestricted += res.skippedRestricted;
          if (res.items.length > 0) {
            localStore.update((st) => {
              const map = new Map(st.coursewares.map((x) => [x.id, x]));
              for (const item of res.items) {
                map.set(item.id, item);
              }
              st.coursewares = Array.from(map.values())
                .sort((a, b) => Date.parse(b.updatedAt) - Date.parse(a.updatedAt))
                .slice(0, 60);
            });
            syncedCount += res.items.length;
          }
        } catch (err) {
          if (err instanceof LocalSessionExpiredError) {
            localStore.update((st) => {
              const target = st.accounts.find((a) => a.id === acc.id);
              if (target) {
                target.sessionStatus = 'EXPIRED';
                target.lastError = '同步历史课件时检测到登录失效';
              }
            });
            break;
          }
        }
      }
    }
    return { ok: true, syncedCount, skippedRestricted } as T;
  }

  const cwDelMatch = path.match(/^\/api\/coursewares\/([^/]+)$/);
  if (cwDelMatch && method === 'DELETE') {
    localStore.update((st) => {
      st.coursewares = st.coursewares.filter((c) => c.id !== cwDelMatch[1]);
    });
    return { ok: true } as T;
  }

  // ---------- 规则、推送与 BYOK AI 密钥 ----------
  if (path === '/api/settings' && method === 'GET') {
    return {
      globalRule: state.globalRule,
      notificationPrefs: state.notificationPrefs,
      pushChannels: {
        barkUrl: state.pushChannels.barkUrl ? maskLocalSecret(state.pushChannels.barkUrl) : '',
        pushPlusToken: state.pushChannels.pushPlusToken ? maskLocalSecret(state.pushChannels.pushPlusToken) : '',
        emailTo: state.pushChannels.emailTo ?? '',
        webhookUrl: state.pushChannels.webhookUrl ? maskLocalSecret(state.pushChannels.webhookUrl) : '',
      },
    } as T;
  }

  if (path === '/api/settings/rules' && method === 'PUT') {
    localStore.update((s) => {
      s.globalRule = { ...s.globalRule, ...(body as Partial<CourseRule>) };
    });
    return { ok: true, globalRule: localStore.get().globalRule } as T;
  }

  if (path === '/api/settings/notifications' && method === 'PUT') {
    const prefs = body.notificationPrefs as NotificationPrefs | undefined;
    const ch = body.pushChannels as Partial<PushChannelsConfig> | undefined;
    localStore.update((s) => {
      if (prefs) s.notificationPrefs = prefs;
      if (ch) {
        s.pushChannels = {
          barkUrl: ch.barkUrl && !ch.barkUrl.includes('****') ? ch.barkUrl : ch.barkUrl === '' ? '' : s.pushChannels.barkUrl,
          pushPlusToken:
            ch.pushPlusToken && !ch.pushPlusToken.includes('****')
              ? ch.pushPlusToken
              : ch.pushPlusToken === ''
                ? ''
                : s.pushChannels.pushPlusToken,
          emailTo: ch.emailTo ?? s.pushChannels.emailTo,
          webhookUrl:
            ch.webhookUrl && !ch.webhookUrl.includes('****')
              ? ch.webhookUrl
              : ch.webhookUrl === ''
                ? ''
                : s.pushChannels.webhookUrl,
        };
      }
    });
    return { ok: true } as T;
  }

  if (path === '/api/settings/notifications/test' && method === 'POST') {
    await localMonitorEngine.notifyUser('SYSTEM', '雨课云助手本地测试', '手机本地通知与语音通道工作正常！', true);
    return { channelsAttempted: ['local_device'] } as T;
  }

  if (path === '/api/ai-keys' && method === 'GET') {
    const sorted = [...state.aiKeys].sort((a, b) => a.priority - b.priority);
    return {
      keys: sorted.map((k) => ({
        id: k.id,
        name: k.name,
        provider: k.provider,
        baseUrl: k.baseUrl,
        model: k.model,
        apiKeyMasked: maskLocalSecret(k.apiKey),
        priority: k.priority,
        enabled: k.enabled,
      })),
    } as T;
  }

  if (path === '/api/ai-keys' && method === 'POST') {
    const item: LocalAiKey = {
      id: `key_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
      name: String(body.name ?? 'AI 密钥'),
      provider: body.provider as LocalAiKey['provider'],
      apiKey: String(body.apiKey ?? ''),
      baseUrl: String(body.baseUrl ?? ''),
      model: String(body.model ?? ''),
      priority: Number(body.priority ?? state.aiKeys.length),
      enabled: true,
    };
    localStore.update((s) => {
      s.aiKeys.push(item);
    });
    return { ...item, apiKeyMasked: maskLocalSecret(item.apiKey) } as T;
  }

  const keyTestMatch = path.match(/^\/api\/ai-keys\/([^/]+)\/test$/);
  if (keyTestMatch && method === 'POST') {
    const key = state.aiKeys.find((k) => k.id === keyTestMatch[1]);
    if (!key) throw new Error('密钥不存在');
    return (await localTestAiKey(key)) as T;
  }

  const keyMatch = path.match(/^\/api\/ai-keys\/([^/]+)$/);
  if (keyMatch) {
    const keyId = keyMatch[1]!;
    if (method === 'PATCH') {
      localStore.update((s) => {
        const target = s.aiKeys.find((k) => k.id === keyId);
        if (!target) return;
        if (typeof body.priority === 'number') target.priority = body.priority;
        if (typeof body.enabled === 'boolean') target.enabled = body.enabled;
      });
      return { ok: true } as T;
    }
    if (method === 'DELETE') {
      localStore.update((s) => {
        s.aiKeys = s.aiKeys.filter((k) => k.id !== keyId);
      });
      return { ok: true } as T;
    }
  }

  throw new Error(`本地模式暂不支持该接口：${path}`);
}
