import {
  DEFAULT_COURSE_RULE,
  DEFAULT_NOTIFICATION_PREFS,
  type AiProvider,
  type CourseRule,
  type EventKind,
  type NotificationPrefs,
  type PushChannelsConfig,
  type YktDomainHost,
} from '@ykt/shared';
import type { HomeworkItem, LessonEventItem, PendingAnswerItem } from '@/context/AppContext';

export interface LocalYktAccount {
  id: string;
  domain: YktDomainHost;
  yktUserId: string;
  displayName: string;
  sessionId: string;
  sessionStatus: 'VALID' | 'EXPIRED';
  monitorEnabled: boolean;
  pollIntervalSec: number;
  lastPollAt: string | null;
  lastError: string;
  demo?: boolean;
}

export interface LocalCourseItem {
  id: string;
  yktAccountId: string;
  classroomId: string;
  courseName: string;
  classroomName: string;
  teacherName: string;
  selected: boolean;
}

export interface LocalAiKey {
  id: string;
  name: string;
  provider: AiProvider;
  apiKey: string;
  baseUrl: string;
  model: string;
  priority: number;
  enabled: boolean;
}

export interface LocalHomeworkRecord extends HomeworkItem {
  yktAccountId: string;
  classroomId: string;
  hwId: string;
  contentHash: string;
  lastNotifiedHash: string;
}

export interface LocalCoursewareSlide {
  index: number;
  cover: string;
  hasProblem: boolean;
  problemType?: number;
}

export interface LocalCoursewareArchive {
  id: string;
  yktAccountId: string;
  classroomId: string;
  courseName: string;
  sourceType: 'LESSON_LIVE' | 'LESSON_HISTORY' | 'COURSEWARE_PUSH';
  sourceId: string;
  title: string;
  slideCount: number;
  problemCount: number;
  previewCover: string;
  slides: LocalCoursewareSlide[];
  capturedAt: string;
  updatedAt: string;
}

export interface LocalState {
  monitorRunning: boolean;
  accounts: LocalYktAccount[];
  courses: LocalCourseItem[];
  globalRule: CourseRule;
  notificationPrefs: NotificationPrefs;
  pushChannels: PushChannelsConfig;
  aiKeys: LocalAiKey[];
  events: LessonEventItem[];
  pendingAnswers: PendingAnswerItem[];
  homeworks: LocalHomeworkRecord[];
  coursewares: LocalCoursewareArchive[];
}

const STORAGE_KEY = 'ykt_local_standalone_state_v1';

const DEFAULT_STATE: LocalState = {
  monitorRunning: false,
  accounts: [],
  courses: [],
  globalRule: { ...DEFAULT_COURSE_RULE },
  notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS },
  pushChannels: { barkUrl: '', pushPlusToken: '', emailTo: '', webhookUrl: '' },
  aiKeys: [],
  events: [],
  pendingAnswers: [],
  homeworks: [],
  coursewares: [],
};

type StateListener = () => void;

class LocalStateStore {
  private state: LocalState;
  private listeners = new Set<StateListener>();

  constructor() {
    this.state = this.load();
  }

  private load(): LocalState {
    try {
      const raw = localStorage.getItem(STORAGE_KEY);
      if (!raw) return structuredClone(DEFAULT_STATE);
      const parsed = JSON.parse(raw) as Partial<LocalState>;
      return {
        ...structuredClone(DEFAULT_STATE),
        ...parsed,
        monitorRunning: false, // 重启 App 后等待用户手动点击或自动恢复
        globalRule: { ...DEFAULT_COURSE_RULE, ...(parsed.globalRule ?? {}) },
        notificationPrefs: { ...DEFAULT_NOTIFICATION_PREFS, ...(parsed.notificationPrefs ?? {}) },
        pushChannels: { ...DEFAULT_STATE.pushChannels, ...(parsed.pushChannels ?? {}) },
      };
    } catch {
      return structuredClone(DEFAULT_STATE);
    }
  }

  private save(): void {
    try {
      const toPersist: LocalState = {
        ...this.state,
        events: this.state.events.slice(0, 200),
        pendingAnswers: this.state.pendingAnswers.slice(0, 40),
        coursewares: this.state.coursewares.slice(0, 60),
      };
      localStorage.setItem(STORAGE_KEY, JSON.stringify(toPersist));
    } catch {
      // Storage quota fallback
    }
  }

  get(): LocalState {
    return this.state;
  }

  update(mutator: (draft: LocalState) => void): void {
    mutator(this.state);
    this.save();
    for (const fn of this.listeners) fn();
  }

  subscribe(fn: StateListener): () => void {
    this.listeners.add(fn);
    return () => this.listeners.delete(fn);
  }

  appendEvent(kind: EventKind, summary: string, courseName = ''): LessonEventItem {
    const item: LessonEventItem = {
      id: `ev_${Date.now()}_${Math.random().toString(36).slice(2, 7)}`,
      courseName,
      kind,
      summary,
      createdAt: new Date().toISOString(),
    };
    this.update((s) => {
      s.events = [item, ...s.events].slice(0, 200);
    });
    return item;
  }
}

export const localStore = new LocalStateStore();

export function maskLocalSecret(secret: string): string {
  const s = secret.trim();
  if (!s) return '';
  if (s.length <= 8) return '****';
  return `${s.slice(0, 3)}****${s.slice(-4)}`;
}
