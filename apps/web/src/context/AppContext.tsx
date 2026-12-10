import React, { createContext, useCallback, useContext, useEffect, useRef, useState } from 'react';
import { toast } from 'sonner';
import {
  apiRequest,
  clearAuthTokens,
  getAccessToken,
  getRunMode,
  getWsUrl,
  setAuthTokens,
  setRunMode,
  type AppRunMode,
} from '@/api/client';
import { localMonitorEngine } from '@/local/local-engine';
import { localStore } from '@/local/store';
import { triggerLocalAlert } from '@/services/native';

export interface UserProfile {
  id: string;
  email: string;
  role: 'USER' | 'ADMIN';
  membershipExpiresAt: string | null;
  membershipActive: boolean;
  maxYktAccounts: number;
  maxConcurrentLessons: number;
}

export interface PublicSystemInfo {
  allowRegister: boolean;
  requireInviteCode: boolean;
  announcement: string;
  vapidPublicKey: string | null;
}

export interface MembershipSummary {
  active: boolean;
  expiresAt: string | null;
  maxYktAccounts: number;
  usedYktAccounts: number;
  maxConcurrentLessons: number;
}

export interface PendingAnswerItem {
  id: string;
  yktAccountId: string;
  lessonId: string;
  courseName: string;
  problemId: string;
  problemType: number;
  optionsJson: string[];
  maxChoices: number;
  blanksCount: number;
  slideCoverUrl: string;
  aiAnswerJson: {
    choices?: string[];
    text?: string;
    blanks?: string[];
    confidence?: number;
    reasoning?: string;
    provider?: string;
  } | null;
  autoFallback: boolean;
  deadlineAt: string | null;
  status: string;
  resultNote: string;
  createdAt: string;
}

export interface ActiveLessonSummary {
  yktAccountId: string;
  domain: string;
  lessonId: string;
  classroomId: string;
  courseName: string;
  connected: boolean;
}

export interface LessonEventItem {
  id: string;
  courseName: string;
  kind: string;
  summary: string;
  createdAt: string;
}

export interface HomeworkItem {
  id: string;
  courseName: string;
  hwType: 'QUIZ' | 'EXERCISE';
  title: string;
  contentSummary: string;
  deadlineAt: string | null;
  detailUrl: string;
  updatedAt: string;
}

interface AppContextValue {
  ready: boolean;
  runMode: AppRunMode;
  switchRunMode: (mode: AppRunMode) => void;
  localMonitoring: boolean;
  toggleLocalMonitoring: () => Promise<void>;
  triggerLocalDemo: () => void;
  user: UserProfile | null;
  publicInfo: PublicSystemInfo | null;
  wsConnected: boolean;
  voiceTtsEnabled: boolean;
  setVoiceTtsEnabled: (enabled: boolean) => void;
  membership: MembershipSummary | null;
  activeLessons: ActiveLessonSummary[];
  pendingAnswers: PendingAnswerItem[];
  recentEvents: LessonEventItem[];
  homeworks: HomeworkItem[];
  login: (email: string, password: string) => Promise<void>;
  register: (email: string, password: string, inviteCode: string) => Promise<void>;
  logout: () => void;
  refreshMe: () => Promise<void>;
  refreshPublicInfo: () => Promise<PublicSystemInfo | null>;
  loadOverview: () => Promise<void>;
  loadHomeworks: () => Promise<void>;
}

const AppContext = createContext<AppContextValue | null>(null);

export function AppProvider({ children }: { children: React.ReactNode }) {
  const [runMode, setRunModeState] = useState<AppRunMode>(() => getRunMode());
  const [localMonitoring, setLocalMonitoring] = useState<boolean>(() => localMonitorEngine.isMonitoring());
  const [ready, setReady] = useState(false);
  const [user, setUser] = useState<UserProfile | null>(null);
  const [publicInfo, setPublicInfo] = useState<PublicSystemInfo | null>(null);
  const [wsConnected, setWsConnected] = useState(false);
  const [voiceTtsEnabled, setVoiceTtsEnabled] = useState(false);
  const [membership, setMembership] = useState<MembershipSummary | null>(null);
  const [activeLessons, setActiveLessons] = useState<ActiveLessonSummary[]>([]);
  const [pendingAnswers, setPendingAnswers] = useState<PendingAnswerItem[]>([]);
  const [recentEvents, setRecentEvents] = useState<LessonEventItem[]>([]);
  const [homeworks, setHomeworks] = useState<HomeworkItem[]>([]);

  const wsRef = useRef<WebSocket | null>(null);
  const reconnectTimerRef = useRef<number | null>(null);
  const voiceRef = useRef(false);
  voiceRef.current = voiceTtsEnabled;

  const refreshMe = useCallback(async () => {
    if (!getAccessToken()) return;
    const me = await apiRequest<UserProfile>('/api/auth/me');
    setUser(me);
  }, []);

  const loadOverview = useCallback(async () => {
    if (getRunMode() === 'cloud' && !getAccessToken()) return;
    const data = await apiRequest<{
      membership: MembershipSummary | null;
      activeLessons: ActiveLessonSummary[];
      pendingAnswers: PendingAnswerItem[];
      recentEvents: LessonEventItem[];
    }>('/api/overview');
    setMembership(data.membership);
    setActiveLessons(data.activeLessons);
    setPendingAnswers(data.pendingAnswers);
    setRecentEvents(data.recentEvents);
  }, []);

  const loadHomeworks = useCallback(async () => {
    if (getRunMode() === 'cloud' && !getAccessToken()) return;
    const data = await apiRequest<{ homeworks: HomeworkItem[] }>('/api/homeworks');
    setHomeworks(data.homeworks);
  }, []);

  const disconnectWs = useCallback(() => {
    if (reconnectTimerRef.current) {
      window.clearTimeout(reconnectTimerRef.current);
      reconnectTimerRef.current = null;
    }
    if (wsRef.current) {
      wsRef.current.close();
      wsRef.current = null;
    }
    setWsConnected(false);
  }, []);

  const connectWs = useCallback(() => {
    const token = getAccessToken();
    if (!token) return;
    if (wsRef.current && wsRef.current.readyState === WebSocket.OPEN) return;

    const ws = new WebSocket(getWsUrl(token));
    wsRef.current = ws;

    ws.onopen = () => setWsConnected(true);
    ws.onmessage = (ev) => {
      try {
        const msg = JSON.parse(String(ev.data)) as { type: string; data?: Record<string, unknown> };
        if (
          msg.type === 'PENDING_ANSWER' ||
          msg.type === 'PENDING_ANSWER_UPDATED' ||
          msg.type === 'LESSON_STATUS'
        ) {
          void loadOverview();
        } else if (msg.type === 'HOMEWORK_UPDATED') {
          void loadHomeworks();
        } else if (msg.type === 'LESSON_EVENT' && msg.data) {
          const title = String(msg.data.title ?? '雨课云助手');
          const body = String(msg.data.body ?? '');
          if (body) {
            if (msg.data.urgent) {
              toast.warning(title, { description: body, duration: 6000 });
              void triggerLocalAlert(title, body, voiceRef.current);
            } else {
              toast.info(title, { description: body });
            }
          }
          void loadOverview();
        }
      } catch {
        // ignore malformed frames
      }
    };

    ws.onclose = () => {
      setWsConnected(false);
      wsRef.current = null;
      if (getAccessToken()) {
        if (reconnectTimerRef.current) window.clearTimeout(reconnectTimerRef.current);
        reconnectTimerRef.current = window.setTimeout(() => connectWs(), 3000);
      }
    };
  }, [loadHomeworks, loadOverview]);

  useEffect(() => {
    let active = true;
    (async () => {
      if (runMode === 'local') {
        const localUser = await apiRequest<UserProfile>('/api/auth/me');
        if (active) {
          setUser(localUser);
          setPublicInfo(null);
          setReady(true);
        }
        return;
      }

      try {
        const pub = await apiRequest<PublicSystemInfo>('/api/system/public', { skipAuth: true });
        if (active) setPublicInfo(pub);
      } catch {
        // ignore
      }
      if (getAccessToken()) {
        try {
          const me = await apiRequest<UserProfile>('/api/auth/me');
          if (active) setUser(me);
        } catch {
          clearAuthTokens();
          if (active) setUser(null);
        }
      } else if (active) {
        setUser(null);
      }
      if (active) setReady(true);
    })();
    return () => {
      active = false;
    };
  }, [runMode]);

  useEffect(() => {
    if (runMode === 'local') {
      disconnectWs();
      setLocalMonitoring(localMonitorEngine.isMonitoring());
      setWsConnected(localMonitorEngine.isMonitoring());
      void loadOverview();
      void loadHomeworks();
      const unsub = localStore.subscribe(() => {
        const running = localMonitorEngine.isMonitoring();
        setLocalMonitoring(running);
        setWsConnected(running);
        void loadOverview();
        void loadHomeworks();
      });
      return () => {
        unsub();
      };
    }

    if (user) {
      connectWs();
      void loadOverview();
    } else {
      disconnectWs();
    }
    return () => disconnectWs();
  }, [runMode, user, connectWs, disconnectWs, loadOverview, loadHomeworks]);

  const switchRunMode = useCallback(
    (nextMode: AppRunMode) => {
      if (nextMode === runMode) return;
      if (runMode === 'local' && localMonitorEngine.isMonitoring()) {
        void localMonitorEngine.stopMonitoring();
      }
      disconnectWs();
      setRunMode(nextMode);
      setReady(false);
      setRunModeState(nextMode);
    },
    [runMode, disconnectWs],
  );

  const toggleLocalMonitoring = useCallback(async () => {
    if (localMonitorEngine.isMonitoring()) {
      await localMonitorEngine.stopMonitoring();
      toast.info('已停止手机本地课堂监测');
    } else {
      await localMonitorEngine.startMonitoring();
      toast.success('已开启手机本地课堂监测');
    }
  }, []);

  const triggerLocalDemo = useCallback(() => {
    localMonitorEngine.triggerDemoLesson();
    toast.success('已触发本地模拟课堂与半自动答题卡片');
  }, []);

  const login = useCallback(async (email: string, password: string) => {
    const res = await apiRequest<{
      accessToken: string;
      refreshToken: string;
      user: UserProfile;
    }>('/api/auth/login', {
      method: 'POST',
      body: { email, password },
      skipAuth: true,
    });
    setAuthTokens(res.accessToken, res.refreshToken);
    setUser(res.user);
  }, []);

  const register = useCallback(async (email: string, password: string, inviteCode: string) => {
    const res = await apiRequest<{
      accessToken: string;
      refreshToken: string;
      user: UserProfile;
    }>('/api/auth/register', {
      method: 'POST',
      body: { email, password, inviteCode },
      skipAuth: true,
    });
    setAuthTokens(res.accessToken, res.refreshToken);
    setUser(res.user);
  }, []);

  const refreshPublicInfo = useCallback(async (): Promise<PublicSystemInfo | null> => {
    if (getRunMode() === 'local') {
      setPublicInfo(null);
      return null;
    }
    const pub = await apiRequest<PublicSystemInfo>('/api/system/public', { skipAuth: true });
    setPublicInfo(pub);
    return pub;
  }, []);

  const logout = useCallback(() => {
    clearAuthTokens();
    disconnectWs();
    setUser(null);
    setActiveLessons([]);
    setPendingAnswers([]);
    setRecentEvents([]);
    setHomeworks([]);
  }, [disconnectWs]);

  return (
    <AppContext.Provider
      value={{
        ready,
        runMode,
        switchRunMode,
        localMonitoring,
        toggleLocalMonitoring,
        triggerLocalDemo,
        user,
        publicInfo,
        wsConnected,
        voiceTtsEnabled,
        setVoiceTtsEnabled,
        membership,
        activeLessons,
        pendingAnswers,
        recentEvents,
        homeworks,
        login,
        register,
        logout,
        refreshMe,
        refreshPublicInfo,
        loadOverview,
        loadHomeworks,
      }}
    >
      {children}
    </AppContext.Provider>
  );
}

export function useAppContext(): AppContextValue {
  const ctx = useContext(AppContext);
  if (!ctx) throw new Error('useAppContext must be used inside AppProvider');
  return ctx;
}
