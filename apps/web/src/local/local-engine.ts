import { type AnswerMode, type CourseRule, type EventKind, type YktDomainHost } from '@ykt/shared';
import type { ActiveLessonSummary, PendingAnswerItem } from '@/context/AppContext';
import { triggerLocalAlert } from '@/services/native';
import { localSolveQuestionWithAi } from './ai-solver';
import { isAndroidNative, nativeHttp, YktNative } from './native-bridge';
import { localStore, type LocalYktAccount } from './store';
import {
  LocalActionError,
  localCheckInLesson,
  localExchangeWebLogin,
  localFetchActiveLessons,
  localFetchCourseHomeworks,
  localFetchPresentation,
  localFetchUserProfile,
  LocalLessonEntryError,
  LocalSessionExpiredError,
  localSubmitAnswer,
  openNativeWebSocket,
  type LocalActiveLesson,
  type LocalAnswerPayload,
  type LocalLessonAccess,
  type LocalQuestion,
  type LocalSlide,
} from './ykt-protocol';

interface LocalQrTask {
  taskId: string;
  domain: YktDomainHost;
  stage: 'CONNECTING' | 'WAITING_SCAN' | 'VERIFYING' | 'SUCCESS' | 'FAILED' | 'EXPIRED' | 'CANCELLED';
  qrImageDataUrl: string | null;
  message: string;
  expiresAt: string;
  closeWs?: () => void;
  timeoutId?: number;
}

interface LocalLessonRunner {
  key: string;
  account: LocalYktAccount;
  lesson: LocalActiveLesson;
  access: LocalLessonAccess;
  connected: boolean;
  stopped: boolean;
  retryCount: number;
  closeWs?: () => void;
  reconnectTimer?: number;
  slidesByPres: Map<string, LocalSlide[]>;
  questionsById: Map<string, LocalQuestion>;
  questionBySlideId: Map<string, LocalQuestion>;
  handled: Set<string>;
  claimed: Set<string>;
  pendingTimers: Map<string, number>;
  pendingData: Map<string, { q: LocalQuestion; answer: LocalAnswerPayload | null; deadlineMs: number | null; source: string }>;
}

const BACKOFF_MS = [1000, 2000, 4000, 8000, 16000, 30000];
const MAX_MONITOR_MS = 4 * 60 * 60 * 1000; // 单次手机前台保活最长 4 小时

function modeForType(rule: CourseRule, t: number): AnswerMode {
  switch (t) {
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
      return 'SEMI_AUTO';
  }
}

function formatAnswerText(a: LocalAnswerPayload): string {
  if (a.kind === 'choices') return a.choices.join(' ');
  if (a.kind === 'blanks') return a.blanks.join(' / ');
  return a.text.trim() || '（空白）';
}

class LocalMonitorEngine {
  private pollTimer: number | null = null;
  private hwTimer: number | null = null;
  private maxRunTimer: number | null = null;
  private runners = new Map<string, LocalLessonRunner>();
  private qrTasks = new Map<string, LocalQrTask>();
  private dynamicQrAlerted = new Set<string>();
  private entryCooldown = new Map<string, number>();
  private demoActive = false;

  isMonitoring(): boolean {
    return localStore.get().monitorRunning;
  }

  getActiveLessons(): ActiveLessonSummary[] {
    const real = Array.from(this.runners.values())
      .filter((r) => !r.stopped)
      .map((r) => ({
        yktAccountId: r.account.id,
        domain: r.account.domain,
        lessonId: r.lesson.id,
        classroomId: r.lesson.classroomId,
        courseName: r.lesson.courseName,
        connected: r.connected,
      }));
    if (this.demoActive) {
      real.unshift({
        yktAccountId: 'demo',
        domain: 'changjiang.yuketang.cn',
        lessonId: 'demo-999',
        classroomId: 'demo-cls',
        courseName: '【本地演示】高等数学（模拟课堂）',
        connected: true,
      });
    }
    return real;
  }

  async startMonitoring(): Promise<void> {
    if (this.isMonitoring()) return;

    const validAccounts = localStore
      .get()
      .accounts.filter((a) => a.monitorEnabled && a.sessionStatus === 'VALID');

    localStore.update((s) => {
      s.monitorRunning = true;
    });

    if (isAndroidNative()) {
      await YktNative.startForegroundMonitor({
        title: '雨课云助手 · 手机本地监测中',
        text:
          validAccounts.length > 0
            ? `正在监测 ${validAccounts.length} 个雨课堂账号（单次最长 4 小时）`
            : '监测服务已开启，请绑定雨课堂账号',
      }).catch(() => {});

      // 首次真实账号监测提示申请电池优化豁免（仅引导一次，不强制阻塞）
      if (validAccounts.length > 0 && !localStorage.getItem('ykt_battery_prompted')) {
        localStorage.setItem('ykt_battery_prompted', '1');
        const status = await YktNative.getBackgroundStatus().catch(() => null);
        if (status && !status.ignoringBatteryOptimizations) {
          await YktNative.requestBatteryOptimizationExemption().catch(() => {});
        }
      }
    }

    localStore.appendEvent('SYSTEM', '已开启手机本地课堂监测（单次最长 4 小时）');
    void this.tickPoll();

    this.pollTimer = window.setInterval(() => void this.tickPoll(), 8_000);
    this.hwTimer = window.setInterval(() => void this.syncAllHomeworks(), 5 * 60 * 1000);
    this.maxRunTimer = window.setTimeout(() => {
      localStore.appendEvent('SYSTEM', '已达到单次 4 小时本地监测时长上限，已自动停止，需要时请重新开启');
      void this.stopMonitoring();
    }, MAX_MONITOR_MS);
  }

  async stopMonitoring(): Promise<void> {
    if (this.pollTimer) window.clearInterval(this.pollTimer);
    if (this.hwTimer) window.clearInterval(this.hwTimer);
    if (this.maxRunTimer) window.clearTimeout(this.maxRunTimer);
    this.pollTimer = null;
    this.hwTimer = null;
    this.maxRunTimer = null;
    this.demoActive = false;

    for (const r of this.runners.values()) {
      this.stopRunner(r);
    }
    this.runners.clear();

    localStore.update((s) => {
      s.monitorRunning = false;
    });

    if (isAndroidNative()) {
      await YktNative.stopForegroundMonitor().catch(() => {});
    }
    localStore.appendEvent('SYSTEM', '已停止手机本地课堂监测');
  }

  async retryNow(accountId?: string): Promise<{ polledAccounts: number }> {
    for (const k of Array.from(this.entryCooldown.keys())) {
      if (!accountId || k.startsWith(`${accountId}:`)) {
        this.entryCooldown.delete(k);
      }
    }
    for (const k of Array.from(this.dynamicQrAlerted.values())) {
      if (!accountId || k.startsWith(`${accountId}:`)) {
        this.dynamicQrAlerted.delete(k);
      }
    }
    if (!this.isMonitoring()) {
      await this.startMonitoring();
      return { polledAccounts: localStore.get().accounts.filter((a) => a.sessionStatus === 'VALID').length };
    }
    await this.tickPoll();
    return {
      polledAccounts: localStore
        .get()
        .accounts.filter((a) => a.sessionStatus === 'VALID' && (!accountId || a.id === accountId)).length,
    };
  }

  /** 启动本地模拟课堂与半自动答题卡片，方便零配置体验完整流程 */
  triggerDemoLesson(): void {
    this.demoActive = true;
    const problemId = String(Math.floor(7000 + Math.random() * 900));
    const deadlineAt = new Date(Date.now() + 45_000).toISOString();

    const demoItem: PendingAnswerItem = {
      id: `demo_${Date.now()}`,
      yktAccountId: 'demo',
      lessonId: 'demo-999',
      courseName: '【本地演示】高等数学（模拟课堂）',
      problemId,
      problemType: 1,
      optionsJson: ['A', 'B', 'C', 'D'],
      maxChoices: 1,
      blanksCount: 0,
      slideCoverUrl: '',
      aiAnswerJson: {
        choices: ['B'],
        confidence: 0.94,
        reasoning: '本地演示：结合前 3 页课件洛必达法则推导，推荐选项 B（点击确认仅本地模拟，不会发往真实课堂）。',
        provider: 'DEMO/本地模拟',
      },
      autoFallback: true,
      deadlineAt,
      status: 'PENDING',
      resultNote: '',
      createdAt: new Date().toISOString(),
    };

    localStore.update((s) => {
      s.pendingAnswers = [demoItem, ...s.pendingAnswers.filter((p) => p.yktAccountId !== 'demo')];
    });
    void this.notifyUser(
      'QUESTION',
      '【本地演示】高等数学',
      `模拟老师发布了单选题 #${problemId}，AI 推荐 B，请在待确认卡片体验一键提交！`,
      true,
    );
  }

  // ---------- 本地二维码登录（5 分钟单码等待，不 55 秒自动换码） ----------

  startQrLogin(domain: YktDomainHost): Omit<LocalQrTask, 'closeWs' | 'timeoutId'> {
    for (const t of this.qrTasks.values()) {
      if (t.stage === 'CONNECTING' || t.stage === 'WAITING_SCAN') {
        this.cancelQrLogin(t.taskId);
      }
    }

    const taskId = `qr_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`;
    const task: LocalQrTask = {
      taskId,
      domain,
      stage: 'CONNECTING',
      qrImageDataUrl: null,
      message: '正在连接雨课堂扫码服务...',
      expiresAt: new Date(Date.now() + 5 * 60 * 1000).toISOString(),
    };
    this.qrTasks.set(taskId, task);

    // 扫码期间如果没开监测，也临时拉起前台通知保护切到微信不断连
    const shouldTempForeground = isAndroidNative() && !this.isMonitoring();
    if (shouldTempForeground) {
      void YktNative.startForegroundMonitor({
        title: '雨课云助手 · 正在等待微信扫码',
        text: '切到微信扫一扫后请返回助手完成验证',
      }).catch(() => {});
    }

    const stopTempForeground = () => {
      if (shouldTempForeground && !this.isMonitoring()) {
        void YktNative.stopForegroundMonitor().catch(() => {});
      }
    };

    let exchanging = false;

    const sock = openNativeWebSocket({
      url: `wss://${domain}/wsapp/`,
      headers: { Referer: `https://${domain}/`, 'xt-agent': 'web' },
      onOpen: () => {
        sock.send(
          JSON.stringify({
            op: 'requestlogin',
            role: 'web',
            version: 1.4,
            type: 'qrcode',
            from: 'web',
          }),
        );
      },
      onMessage: async (raw) => {
        let root: Record<string, unknown>;
        try {
          root = JSON.parse(raw) as Record<string, unknown>;
        } catch {
          return;
        }
        const op = String(root.op ?? '');
        if (op === 'requestlogin' && !exchanging) {
          const ticket = typeof root.ticket === 'string' ? root.ticket.trim() : '';
          if (!ticket.startsWith('https://')) {
            task.stage = 'FAILED';
            task.message = '未收到有效的二维码地址';
            sock.close();
            stopTempForeground();
            return;
          }
          try {
            const img = await nativeHttp({
              url: ticket,
              method: 'GET',
              returnBase64: true,
              followRedirects: true,
            });
            if (!img.ok || !img.base64) throw new Error('下载二维码失败');
            if (!exchanging && task.stage !== 'CANCELLED') {
              task.qrImageDataUrl = `data:${img.mimeType || 'image/png'};base64,${img.base64}`;
              task.stage = 'WAITING_SCAN';
              task.message = '请点击「保存」把二维码存到相册，去微信扫一扫识别确认（单码保持 5 分钟）';
            }
          } catch {
            if (!exchanging) {
              task.stage = 'FAILED';
              task.message = '下载二维码失败，请重试';
              sock.close();
              stopTempForeground();
            }
          }
        } else if (op === 'loginsuccess' && !exchanging) {
          exchanging = true;
          task.stage = 'VERIFYING';
          task.message = '已扫码确认，正在交换会话并验证账号...';
          try {
            const uid = root.UserID;
            const auth = typeof root.Auth === 'string' ? root.Auth.trim() : '';
            if ((typeof uid !== 'string' && typeof uid !== 'number') || !auth) {
              throw new Error('扫码返回缺少校验参数');
            }
            const sessionId = await localExchangeWebLogin(domain, uid, auth);
            const profile = await localFetchUserProfile(domain, sessionId);
            this.upsertAccount(profile);
            task.stage = 'SUCCESS';
            task.message = `绑定成功：${profile.displayName}`;
            sock.close();
            if (task.timeoutId) window.clearTimeout(task.timeoutId);
            stopTempForeground();
          } catch (err) {
            task.stage = 'FAILED';
            task.message = err instanceof Error ? err.message : '会话交换失败，请重新扫码';
            sock.close();
            if (task.timeoutId) window.clearTimeout(task.timeoutId);
            stopTempForeground();
          }
        }
      },
      onError: () => {
        if (!exchanging && (task.stage === 'CONNECTING' || task.stage === 'WAITING_SCAN')) {
          task.stage = 'FAILED';
          task.message = '扫码连接中断，请重新获取二维码';
          stopTempForeground();
        }
      },
      onClose: () => {
        if (!exchanging && (task.stage === 'CONNECTING' || task.stage === 'WAITING_SCAN')) {
          task.stage = 'EXPIRED';
          task.message = '二维码连接已结束，请重新获取二维码';
          stopTempForeground();
        }
      },
    });

    task.closeWs = () => {
      sock.close();
      stopTempForeground();
    };
    task.timeoutId = window.setTimeout(() => {
      if (task.stage === 'CONNECTING' || task.stage === 'WAITING_SCAN') {
        task.stage = 'EXPIRED';
        task.message = '单张二维码等待已满 5 分钟，请重新获取';
        sock.close();
        stopTempForeground();
      }
    }, 5 * 60 * 1000);

    return this.getQrTask(taskId)!;
  }

  getQrTask(taskId: string): Omit<LocalQrTask, 'closeWs' | 'timeoutId'> | null {
    const t = this.qrTasks.get(taskId);
    if (!t) return null;
    return {
      taskId: t.taskId,
      domain: t.domain,
      stage: t.stage,
      qrImageDataUrl: t.qrImageDataUrl,
      message: t.message,
      expiresAt: t.expiresAt,
    };
  }

  cancelQrLogin(taskId: string): void {
    const t = this.qrTasks.get(taskId);
    if (!t) return;
    t.stage = 'CANCELLED';
    t.message = '已取消扫码';
    if (t.timeoutId) window.clearTimeout(t.timeoutId);
    t.closeWs?.();
  }

  upsertAccount(profile: {
    yktUserId: string;
    displayName: string;
    domain: YktDomainHost;
    sessionId: string;
  }): LocalYktAccount {
    let saved!: LocalYktAccount;
    localStore.update((s) => {
      const idx = s.accounts.findIndex(
        (a) => a.domain === profile.domain && a.yktUserId === profile.yktUserId,
      );
      if (idx >= 0) {
        const prev = s.accounts[idx]!;
        saved = {
          ...prev,
          displayName: profile.displayName,
          sessionId: profile.sessionId,
          sessionStatus: 'VALID',
          lastError: '',
        };
        s.accounts[idx] = saved;
      } else {
        saved = {
          id: `acc_${Date.now()}_${Math.random().toString(36).slice(2, 6)}`,
          domain: profile.domain,
          yktUserId: profile.yktUserId,
          displayName: profile.displayName,
          sessionId: profile.sessionId,
          sessionStatus: 'VALID',
          monitorEnabled: true,
          pollIntervalSec: 30,
          lastPollAt: null,
          lastError: '',
        };
        s.accounts.push(saved);
      }
    });
    return saved;
  }

  // ---------- 课堂轮询、入课与实时答题状态机 ----------

  private async tickPoll(): Promise<void> {
    if (!this.isMonitoring()) return;
    const now = Date.now();
    const accounts = localStore
      .get()
      .accounts.filter((a) => a.monitorEnabled && a.sessionStatus === 'VALID');

    for (const acc of accounts) {
      const last = acc.lastPollAt ? Date.parse(acc.lastPollAt) : 0;
      if (now - last < Math.max(15, acc.pollIntervalSec) * 1000) continue;

      localStore.update((s) => {
        const target = s.accounts.find((a) => a.id === acc.id);
        if (target) target.lastPollAt = new Date().toISOString();
      });

      let lessons: LocalActiveLesson[];
      try {
        lessons = await localFetchActiveLessons(acc.domain, acc.sessionId);
      } catch (err) {
        if (err instanceof LocalSessionExpiredError) {
          this.markAccountExpired(acc);
        } else {
          localStore.update((s) => {
            const target = s.accounts.find((a) => a.id === acc.id);
            if (target) target.lastError = err instanceof Error ? err.message : '轮询失败';
          });
        }
        continue;
      }

      const accCourses = localStore.get().courses.filter((c) => c.yktAccountId === acc.id);
      const selectedIds = new Set(
        accCourses.length === 0
          ? lessons.map((l) => l.classroomId)
          : accCourses.filter((c) => c.selected).map((c) => c.classroomId),
      );

      const activeIds = new Set<string>();
      for (const lesson of lessons) {
        if (lesson.classroomId && !selectedIds.has(lesson.classroomId)) continue;
        activeIds.add(lesson.id);
        const key = `${acc.id}:${lesson.id}`;
        if (this.runners.has(key)) continue;
        if ((this.entryCooldown.get(key) ?? 0) > Date.now()) continue;
        await this.enterLesson(acc, lesson);
      }

      for (const [key, r] of this.runners.entries()) {
        if (r.account.id === acc.id && !activeIds.has(r.lesson.id)) {
          this.stopRunner(r);
          this.runners.delete(key);
        }
      }
    }
  }

  private async enterLesson(account: LocalYktAccount, lesson: LocalActiveLesson): Promise<void> {
    const key = `${account.id}:${lesson.id}`;
    let access: LocalLessonAccess;
    try {
      access = await localCheckInLesson(account.domain, account.sessionId, lesson);
    } catch (err) {
      if (err instanceof LocalSessionExpiredError) {
        this.markAccountExpired(account);
        return;
      }
      this.entryCooldown.set(key, Date.now() + 60_000);
      if (err instanceof LocalLessonEntryError && err.issue === 'DYNAMIC_QR') {
        if (!this.dynamicQrAlerted.has(key)) {
          this.dynamicQrAlerted.add(key);
          void this.notifyUser(
            'DYNAMIC_QR',
            lesson.courseName,
            `《${lesson.courseName}》开启了动态二维码签到！请立即打开官方雨课堂扫描现场二维码完成考勤。`,
            true,
          );
        }
        return;
      }
      localStore.appendEvent(
        'ERROR',
        `进入《${lesson.courseName}》失败：${err instanceof Error ? err.message : '未知错误'}`,
        lesson.courseName,
      );
      return;
    }

    void this.notifyUser(
      'SIGN_IN',
      lesson.courseName,
      `已进入《${lesson.courseName}》本地监测（考勤状态请以官方雨课堂为准）`,
      false,
    );

    const runner: LocalLessonRunner = {
      key,
      account,
      lesson,
      access,
      connected: false,
      stopped: false,
      retryCount: 0,
      slidesByPres: new Map(),
      questionsById: new Map(),
      questionBySlideId: new Map(),
      handled: new Set(),
      claimed: new Set(),
      pendingTimers: new Map(),
      pendingData: new Map(),
    };
    this.runners.set(key, runner);
    this.connectRunnerWs(runner);
  }

  private connectRunnerWs(runner: LocalLessonRunner): void {
    if (runner.stopped) return;
    const { account, access } = runner;
    const headers: Record<string, string> = {
      Referer: `https://${account.domain}/`,
      'xt-agent': 'web',
      Cookie: `sessionid=${account.sessionId}`,
    };
    if (access.bearer) headers.Authorization = `Bearer ${access.bearer}`;

    const sock = openNativeWebSocket({
      url: `wss://${account.domain}/wsapp/`,
      headers,
      onOpen: () => {
        const uid = /^\d+$/.test(account.yktUserId) ? Number(account.yktUserId) : account.yktUserId;
        sock.send(
          JSON.stringify({
            op: 'hello',
            userid: uid,
            role: 'student',
            auth: access.lessonToken,
            lessonid: access.lesson.rawId,
          }),
        );
      },
      onMessage: (raw) => {
        void this.handleLessonMessage(runner, raw);
      },
      onError: () => {
        runner.connected = false;
        this.scheduleReconnect(runner);
      },
      onClose: (code) => {
        runner.connected = false;
        if (!runner.stopped) {
          if (code === 1000 || code === 1001) runner.retryCount = 0;
          this.scheduleReconnect(runner);
        }
      },
    });
    runner.closeWs = () => sock.close();
  }

  private scheduleReconnect(runner: LocalLessonRunner): void {
    if (runner.stopped || runner.reconnectTimer) return;
    const delay = BACKOFF_MS[Math.min(runner.retryCount, BACKOFF_MS.length - 1)] ?? 30_000;
    runner.retryCount += 1;
    runner.reconnectTimer = window.setTimeout(async () => {
      runner.reconnectTimer = undefined;
      if (runner.stopped) return;
      if (runner.retryCount >= 3) {
        try {
          runner.access = await localCheckInLesson(runner.account.domain, runner.account.sessionId, runner.lesson);
        } catch (err) {
          if (err instanceof LocalSessionExpiredError) {
            this.markAccountExpired(runner.account);
            return;
          }
        }
      }
      this.connectRunnerWs(runner);
    }, delay);
  }

  private async handleLessonMessage(runner: LocalLessonRunner, raw: string): Promise<void> {
    let root: Record<string, unknown>;
    try {
      root = JSON.parse(raw) as Record<string, unknown>;
    } catch {
      return;
    }
    const op = String(root.op ?? '');
    if (op === 'hello') {
      runner.connected = true;
      runner.retryCount = 0;
      localStore.update(() => {});
      const presSet = new Set<string>();
      if (typeof root.presentation === 'string' && root.presentation) presSet.add(root.presentation);
      if (Array.isArray(root.timeline)) {
        for (const item of root.timeline) {
          const p = (item as Record<string, unknown>)?.pres;
          if (typeof p === 'string' && p) presSet.add(p);
        }
      }
      for (const p of presSet) await this.loadSlides(runner, p);
      if (Array.isArray(root.unlockedproblem)) {
        for (const pid of root.unlockedproblem) {
          await this.triggerQuestion(runner, String(pid), '');
        }
      }
    } else if (op === 'presentationupdated' || op === 'presentationcreated' || op === 'showpresentation') {
      if (typeof root.presentation === 'string' && root.presentation) {
        await this.loadSlides(runner, root.presentation);
      }
    } else if (op === 'unlockproblem') {
      const prob = (root.problem as Record<string, unknown>) ?? {};
      const pid = String(prob.prob ?? prob.sid ?? '').trim();
      const pres = String(prob.pres ?? root.presentation ?? '').trim();
      const limit = Number(prob.limit ?? 0);
      if (pid) {
        void this.notifyUser('QUESTION', runner.lesson.courseName, `老师发布了新题目 #${pid}`, true);
        await this.triggerQuestion(runner, pid, pres, limit > 0 ? Date.now() + limit * 1000 : null);
      }
    } else if (op === 'callpaused') {
      const name = String(root.name ?? '').trim();
      if (name && name === runner.account.displayName) {
        void this.notifyUser('CALL', runner.lesson.courseName, `老师正在点名：${name}，请立即关注课堂！`, true);
      }
    } else if (op === 'lessonfinished') {
      void this.notifyUser('LESSON_END', runner.lesson.courseName, '本堂课已结束，监测已自动收尾', false);
      this.stopRunner(runner);
      this.runners.delete(runner.key);
    }
  }

  private async loadSlides(runner: LocalLessonRunner, presentationId: string): Promise<boolean> {
    if (!presentationId) return false;
    try {
      const slides = await localFetchPresentation(
        runner.account.domain,
        runner.account.sessionId,
        runner.access,
        presentationId,
      );
      runner.slidesByPres.set(presentationId, slides);
      for (const s of slides) {
        if (s.problem) {
          runner.questionsById.set(s.problem.id, s.problem);
          if (s.id) runner.questionBySlideId.set(s.id, s.problem);
          if (s.problem.answered) runner.handled.add(s.problem.id);
        }
      }
      // 自动归档已加载的课堂 PPT，课后随时可导出高清 PDF
      const archiveSlides = slides
        .filter((s) => Boolean(s.cover))
        .map((s) => ({
          index: s.index,
          cover: s.cover,
          hasProblem: Boolean(s.problem),
          ...(s.problem ? { problemType: s.problem.type } : {}),
        }));
      if (archiveSlides.length > 0) {
        const now = new Date();
        const dateTag = `${now.getMonth() + 1}月${now.getDate()}日`;
        const archiveId = `cw_${runner.account.id}_LIVE_${presentationId}`;
        localStore.update((st) => {
          const existing = st.coursewares.find((c) => c.id === archiveId);
          const nextItem = {
            id: archiveId,
            yktAccountId: runner.account.id,
            classroomId: runner.lesson.classroomId,
            courseName: runner.lesson.courseName,
            sourceType: 'LESSON_LIVE' as const,
            sourceId: presentationId,
            title: existing?.title || `${runner.lesson.courseName} · ${dateTag}课堂课件`,
            slideCount: archiveSlides.length,
            problemCount: archiveSlides.filter((e) => e.hasProblem).length,
            previewCover: archiveSlides[0]?.cover ?? '',
            slides: archiveSlides,
            capturedAt: existing?.capturedAt || now.toISOString(),
            updatedAt: now.toISOString(),
          };
          st.coursewares = [nextItem, ...st.coursewares.filter((c) => c.id !== archiveId)].slice(0, 60);
        });
      }
      return true;
    } catch (err) {
      if (err instanceof LocalSessionExpiredError) this.markAccountExpired(runner.account);
      return false;
    }
  }

  private async triggerQuestion(
    runner: LocalLessonRunner,
    problemId: string,
    presId: string,
    hintDeadlineMs: number | null = null,
  ): Promise<void> {
    let q = runner.questionsById.get(problemId) ?? runner.questionBySlideId.get(problemId);
    if ((!q || !q.cover) && presId) {
      await this.loadSlides(runner, presId);
      q = runner.questionsById.get(problemId) ?? runner.questionBySlideId.get(problemId);
    }
    if (!q || q.answered || runner.handled.has(q.id) || runner.claimed.has(q.id)) return;

    const rule = localStore.get().globalRule;
    const mode = modeForType(rule, q.type);
    if (mode === 'OFF') {
      localStore.appendEvent('ANSWER', `题目 #${q.id}：此题型答题已关闭`, runner.lesson.courseName);
      runner.handled.add(q.id);
      return;
    }

    runner.claimed.add(q.id);
    const deadlineMs =
      q.limitSeconds > 0 && q.sentAtMs > 0 ? q.sentAtMs + Math.round(q.limitSeconds * 1000) : hintDeadlineMs;

    // 严格跳过历史题目页，仅向前收集纯讲义 PPT 封面（避免连续多题时把上道题喂给 AI 导致答成上一题）
    const slides = runner.slidesByPres.get(q.presentationId) ?? [];
    const qIdx = slides.findIndex(
      (s) => s.problem?.id === q!.id || (q!.slideId && s.id === q!.slideId),
    );
    const contextCovers: string[] = [];
    if (qIdx > 0 && rule.contextSlidesCount > 0) {
      const limit = Math.min(rule.contextSlidesCount, 4);
      const seen = new Set<string>();
      if (q.cover) seen.add(q.cover);
      for (let i = qIdx - 1; i >= 0 && contextCovers.length < limit; i -= 1) {
        const s = slides[i];
        if (!s || s.problem) continue;
        if (!s.cover || seen.has(s.cover)) continue;
        seen.add(s.cover);
        contextCovers.push(s.cover);
      }
      contextCovers.reverse();
    }

    let aiRes: Awaited<ReturnType<typeof localSolveQuestionWithAi>> | null = null;
    let failReason = '';
    try {
      const sortedKeys = [...localStore.get().aiKeys].sort((a, b) => a.priority - b.priority);
      aiRes = await localSolveQuestionWithAi(q, contextCovers, sortedKeys);
    } catch (err) {
      failReason = err instanceof Error ? err.message : 'AI 推理失败';
    }

    const lowConf = aiRes !== null && aiRes.confidence < rule.minConfidenceForAuto;
    let answer: LocalAnswerPayload | null = aiRes?.payload ?? null;
    let source = aiRes ? `AI(${aiRes.provider})` : '';

    // 默认安全优先：AI 失败或低置信度转半自动强提醒不乱交
    if ((!aiRes || lowConf) && !rule.allowRandomOrBlankOnAiFailure) {
      this.createPendingCard(
        runner,
        q,
        aiRes,
        answer,
        false,
        deadlineMs,
        lowConf ? 'AI 置信度偏低，已转半自动待你确认' : `AI 未能作答（${failReason}），请手动处理`,
      );
      return;
    }

    if (!answer && rule.allowRandomOrBlankOnAiFailure) {
      answer =
        q.type === 5
          ? { kind: 'text', text: ' ' }
          : q.type === 4
            ? { kind: 'blanks', blanks: Array.from({ length: Math.max(1, q.blanksCount) }, () => ' ') }
            : { kind: 'choices', choices: q.options.slice(0, 1) };
      source = '兜底';
    }

    if (mode === 'SEMI_AUTO' || mode === 'SEMI_AUTO_FALLBACK') {
      const fallbackAuto = mode === 'SEMI_AUTO_FALLBACK' && answer !== null;
      this.createPendingCard(
        runner,
        q,
        aiRes,
        answer,
        fallbackAuto,
        deadlineMs,
        fallbackAuto ? '截止前未操作将自动提交' : '等待你确认提交',
      );
      if (fallbackAuto && answer) {
        const waitMs = this.nearDeadlineWait(deadlineMs, rule);
        const tid = window.setTimeout(() => {
          runner.pendingTimers.delete(q!.id);
          void this.submitGuarded(runner, q!, answer!, `${source}·超时兜底`).then((ok) => {
            this.resolvePendingCard(runner.account.id, runner.lesson.id, q!.id, ok ? 'SUBMITTED' : 'FAILED');
            runner.claimed.delete(q!.id);
          });
        }, waitMs);
        runner.pendingTimers.set(q.id, tid);
      }
      return;
    }

    // FULL_AUTO
    if (!answer) {
      runner.claimed.delete(q.id);
      return;
    }
    const waitMs = rule.nearDeadline ? this.nearDeadlineWait(deadlineMs, rule) : 0;
    if (waitMs > 0) {
      const tid = window.setTimeout(() => {
        runner.pendingTimers.delete(q!.id);
        void this.submitGuarded(runner, q!, answer!, source).finally(() => runner.claimed.delete(q!.id));
      }, waitMs);
      runner.pendingTimers.set(q.id, tid);
    } else {
      await this.submitGuarded(runner, q, answer, source);
      runner.claimed.delete(q.id);
    }
  }

  private nearDeadlineWait(deadlineMs: number | null, rule: CourseRule): number {
    if (!deadlineMs) return 0;
    const leadSec =
      rule.nearDeadlineMinSec +
      Math.random() * Math.max(0, rule.nearDeadlineMaxSec - rule.nearDeadlineMinSec);
    return Math.max(0, deadlineMs - Date.now() - Math.round(leadSec * 1000));
  }

  private createPendingCard(
    runner: LocalLessonRunner,
    q: LocalQuestion,
    aiRes: Awaited<ReturnType<typeof localSolveQuestionWithAi>> | null,
    answer: LocalAnswerPayload | null,
    autoFallback: boolean,
    deadlineMs: number | null,
    note: string,
  ): void {
    runner.pendingData.set(q.id, { q, answer, deadlineMs, source: aiRes ? `AI(${aiRes.provider})` : '人工' });
    const card: PendingAnswerItem = {
      id: `pa_${runner.account.id}_${runner.lesson.id}_${q.id}`,
      yktAccountId: runner.account.id,
      lessonId: runner.lesson.id,
      courseName: runner.lesson.courseName,
      problemId: q.id,
      problemType: q.type,
      optionsJson: q.options,
      maxChoices: q.maxChoices,
      blanksCount: q.blanksCount,
      slideCoverUrl: q.cover,
      aiAnswerJson: aiRes
        ? {
            choices: aiRes.payload.kind === 'choices' ? aiRes.payload.choices : undefined,
            text: aiRes.payload.kind === 'text' ? aiRes.payload.text : undefined,
            blanks: aiRes.payload.kind === 'blanks' ? aiRes.payload.blanks : undefined,
            confidence: aiRes.confidence,
            reasoning: aiRes.reasoning || note,
            provider: `${aiRes.provider}/${aiRes.model}`,
          }
        : { reasoning: note, confidence: 0, provider: '待人工确认' },
      autoFallback,
      deadlineAt: deadlineMs ? new Date(deadlineMs).toISOString() : null,
      status: 'PENDING',
      resultNote: '',
      createdAt: new Date().toISOString(),
    };
    localStore.update((s) => {
      s.pendingAnswers = [card, ...s.pendingAnswers.filter((p) => p.id !== card.id)];
    });
    void this.notifyUser('QUESTION', runner.lesson.courseName, `[半自动待确认] 题目 #${q.id}：${note}`, true);
  }

  async confirmPending(
    cardId: string,
    override?: LocalAnswerPayload,
  ): Promise<{ ok: boolean; note: string }> {
    const card = localStore.get().pendingAnswers.find((p) => p.id === cardId);
    if (!card) return { ok: false, note: '待确认题目不存在' };

    if (card.yktAccountId === 'demo') {
      const txt = override ? formatAnswerText(override) : card.aiAnswerJson?.choices?.join(' ') || 'B';
      localStore.update((s) => {
        s.pendingAnswers = s.pendingAnswers.filter((p) => p.id !== cardId);
      });
      localStore.appendEvent('ANSWER', `【本地演示】模拟提交题目 #${card.problemId}：${txt}`, card.courseName);
      return { ok: true, note: `模拟提交成功：${txt}` };
    }

    const runner = this.runners.get(`${card.yktAccountId}:${card.lessonId}`);
    if (!runner || runner.stopped) {
      return { ok: false, note: '课堂连接已结束，请前往官方雨课堂核对' };
    }
    const tid = runner.pendingTimers.get(card.problemId);
    if (tid) {
      window.clearTimeout(tid);
      runner.pendingTimers.delete(card.problemId);
    }

    const data = runner.pendingData.get(card.problemId);
    const q = data?.q ?? runner.questionsById.get(card.problemId);
    const answer = override ?? data?.answer;
    if (!q || !answer) return { ok: false, note: '缺少可提交的答案' };

    const ok = await this.submitGuarded(runner, q, answer, override ? '人工确认修改' : '人工确认AI建议');
    this.resolvePendingCard(card.yktAccountId, card.lessonId, card.problemId, ok ? 'SUBMITTED' : 'FAILED');
    runner.claimed.delete(card.problemId);
    return {
      ok,
      note: ok ? `已提交：${formatAnswerText(answer)}` : '提交未确认，请前往官方雨课堂核对',
    };
  }

  skipPending(cardId: string): void {
    const card = localStore.get().pendingAnswers.find((p) => p.id === cardId);
    if (!card) return;
    const runner = this.runners.get(`${card.yktAccountId}:${card.lessonId}`);
    if (runner) {
      const tid = runner.pendingTimers.get(card.problemId);
      if (tid) window.clearTimeout(tid);
      runner.pendingTimers.delete(card.problemId);
      runner.handled.add(card.problemId);
      runner.claimed.delete(card.problemId);
    }
    localStore.update((s) => {
      s.pendingAnswers = s.pendingAnswers.filter((p) => p.id !== cardId);
    });
  }

  private resolvePendingCard(accId: string, lessonId: string, probId: string, status: string): void {
    localStore.update((s) => {
      s.pendingAnswers = s.pendingAnswers.filter(
        (p) => !(p.yktAccountId === accId && p.lessonId === lessonId && p.problemId === probId),
      );
    });
    void status;
  }

  private async submitGuarded(
    runner: LocalLessonRunner,
    q: LocalQuestion,
    answer: LocalAnswerPayload,
    source: string,
  ): Promise<boolean> {
    let forceStringId = false;
    let lastErr = '未收到成功确认';
    for (let attempt = 0; attempt < 3 && !runner.stopped; attempt += 1) {
      // 提交前强制复查防止覆盖官方端手动答案
      const refreshed = await this.loadSlides(runner, q.presentationId);
      if (!refreshed) {
        localStore.appendEvent('ANSWER', `题目 #${q.id}：提交前复查失败，暂缓提交`, runner.lesson.courseName);
        return false;
      }
      const fresh = runner.questionsById.get(q.id);
      if (!fresh) return false;
      if (fresh.answered || runner.handled.has(q.id)) {
        runner.handled.add(q.id);
        localStore.appendEvent('ANSWER', `题目 #${q.id} 检测到已有答案，保留现有提交`, runner.lesson.courseName);
        return true;
      }

      try {
        await localSubmitAnswer(runner.account.domain, runner.account.sessionId, runner.access, fresh, answer, forceStringId);
        runner.handled.add(q.id);
        void this.notifyUser(
          'ANSWER',
          runner.lesson.courseName,
          `题目 #${q.id} 已提交（${source}）：${formatAnswerText(answer).slice(0, 120)}`,
          false,
        );
        return true;
      } catch (err) {
        if (err instanceof LocalSessionExpiredError) {
          this.markAccountExpired(runner.account);
          return false;
        }
        if (err instanceof LocalActionError) {
          lastErr = err.message;
          if (!forceStringId && typeof fresh.rawId === 'number' && err.httpStatus === 400 && err.code === 50400) {
            forceStringId = true;
          }
        } else {
          lastErr = err instanceof Error ? err.message : '提交异常';
        }
      }
      await new Promise((r) => setTimeout(r, 350));
    }

    if ((await this.loadSlides(runner, q.presentationId)) && runner.questionsById.get(q.id)?.answered) {
      runner.handled.add(q.id);
      localStore.appendEvent('ANSWER', `题目 #${q.id} 回查已存在答案，确认保留提交`, runner.lesson.courseName);
      return true;
    }

    void this.notifyUser(
      'ANSWER',
      runner.lesson.courseName,
      `题目 #${q.id} 提交未确认（${lastErr}），请前往官方雨课堂核对`,
      true,
    );
    return false;
  }

  async syncAllHomeworks(): Promise<{ syncedCount: number; notifiedCount: number }> {
    const accounts = localStore.get().accounts.filter((a) => a.sessionStatus === 'VALID');
    let syncedCount = 0;
    let notifiedCount = 0;

    for (const acc of accounts) {
      const courses = localStore.get().courses.filter((c) => c.yktAccountId === acc.id && c.selected);
      for (const c of courses) {
        let items;
        try {
          items = await localFetchCourseHomeworks(acc.domain, acc.sessionId, c);
        } catch (err) {
          if (err instanceof LocalSessionExpiredError) {
            this.markAccountExpired(acc);
            break;
          }
          continue;
        }

        for (const item of items) {
          syncedCount += 1;
          const hash = `${item.title}|${item.contentSummary}|${item.deadlineAt ?? ''}`;
          const existing = localStore
            .get()
            .homeworks.find(
              (h) => h.yktAccountId === acc.id && h.hwType === item.hwType && h.hwId === item.hwId,
            );
          const isNew = !existing;
          const changed = existing && existing.lastNotifiedHash !== hash;
          const notExpired = !item.deadlineAt || Date.parse(item.deadlineAt) > Date.now();

          localStore.update((s) => {
            const rec = {
              id: existing?.id ?? `hw_${acc.id}_${item.hwType}_${item.hwId}`,
              yktAccountId: acc.id,
              classroomId: item.classroomId,
              courseName: item.courseName,
              hwType: item.hwType,
              hwId: item.hwId,
              title: item.title,
              contentSummary: item.contentSummary,
              deadlineAt: item.deadlineAt,
              detailUrl: item.detailUrl,
              contentHash: hash,
              lastNotifiedHash: (isNew && notExpired) || changed ? hash : existing?.lastNotifiedHash ?? '',
              updatedAt: new Date().toISOString(),
            };
            s.homeworks = [rec, ...s.homeworks.filter((h) => h.id !== rec.id)];
          });

          if ((isNew && notExpired) || changed) {
            notifiedCount += 1;
            void this.notifyUser(
              'HOMEWORK',
              item.courseName,
              `【${isNew ? '新作业发布' : '作业变更'}】${item.title}`,
              false,
            );
          }
        }
      }
    }
    return { syncedCount, notifiedCount };
  }

  private markAccountExpired(account: LocalYktAccount): void {
    for (const [k, r] of this.runners.entries()) {
      if (r.account.id === account.id) {
        this.stopRunner(r);
        this.runners.delete(k);
      }
    }
    localStore.update((s) => {
      const target = s.accounts.find((a) => a.id === account.id);
      if (target) {
        target.sessionStatus = 'EXPIRED';
        target.monitorEnabled = false;
        target.lastError = '雨课堂会话已失效，请重新扫码绑定';
      }
    });
    void this.notifyUser('ERROR', account.displayName, `账号「${account.displayName}」登录已失效，请重新扫码`, true);
  }

  private stopRunner(runner: LocalLessonRunner): void {
    runner.stopped = true;
    runner.connected = false;
    if (runner.reconnectTimer) window.clearTimeout(runner.reconnectTimer);
    for (const t of runner.pendingTimers.values()) window.clearTimeout(t);
    runner.pendingTimers.clear();
    runner.closeWs?.();
  }

  async notifyUser(kind: EventKind, title: string, body: string, urgent: boolean): Promise<void> {
    localStore.appendEvent(kind, body, title);
    const { notificationPrefs, pushChannels } = localStore.get();
    if (!urgent && !notificationPrefs.events.includes(kind)) return;

    await triggerLocalAlert(title, body, notificationPrefs.voiceTts);

    // 可选外部通道（Bark / PushPlus / Webhook，通过原生 OkHttp 零 CORS 发送）
    if (notificationPrefs.bark && pushChannels.barkUrl) {
      const base = pushChannels.barkUrl.replace(/\/+$/, '');
      void nativeHttp({
        url: `${base}/${encodeURIComponent(title)}/${encodeURIComponent(body)}?group=YKT`,
        method: 'GET',
      }).catch(() => {});
    }
    if (notificationPrefs.pushPlus && pushChannels.pushPlusToken) {
      void nativeHttp({
        url: 'https://www.pushplus.plus/send',
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ token: pushChannels.pushPlusToken, title, content: body }),
      }).catch(() => {});
    }
    if (notificationPrefs.webhook && pushChannels.webhookUrl) {
      void nativeHttp({
        url: pushChannels.webhookUrl,
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ msg_type: 'text', content: { text: `【${title}】\n${body}` }, title, text: body }),
      }).catch(() => {});
    }
  }
}

export const localMonitorEngine = new LocalMonitorEngine();
