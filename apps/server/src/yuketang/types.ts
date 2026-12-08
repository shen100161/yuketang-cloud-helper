import type { LessonEntryIssueCode, ValidationDetailCode, YktDomainHost } from '@ykt/shared';

export type RawId = string | number;

export interface YktUserProfile {
  yktUserId: string;
  displayName: string;
  domain: YktDomainHost;
  sessionId: string;
}

export interface YktCourseItem {
  classroomId: string;
  courseName: string;
  classroomName: string;
  teacherName: string;
}

export interface YktActiveLesson {
  id: string;
  rawId: RawId;
  classroomId: string;
  courseName: string;
}

export interface YktLessonAccess {
  lesson: YktActiveLesson;
  lessonToken: string;
  bearer: string | null;
}

export interface YktSlide {
  id: string;
  index: number;
  cover: string;
  hasProblem: boolean;
  problem?: YktQuestion;
}

export interface YktQuestion {
  id: string;
  rawId: RawId;
  slideId: string;
  slideIndex: number;
  presentationId: string;
  type: number; // 1=单选, 2=多选, 3=投票, 4=填空, 5=主观简答
  options: string[];
  maxChoices: number;
  blanksCount: number;
  cover: string;
  limitSeconds: number;
  sentAtMs: number;
  answered: boolean;
  bodyText: string;
}

export type AnswerPayload =
  | { kind: 'choices'; choices: string[] }
  | { kind: 'blanks'; blanks: string[] }
  | { kind: 'text'; text: string };

export interface YktHomeworkItem {
  classroomId: string;
  courseName: string;
  hwType: 'QUIZ' | 'EXERCISE';
  hwId: string;
  leafId: string;
  skuId: string;
  title: string;
  contentSummary: string;
  deadlineAt: Date | null;
  detailUrl: string;
}

export type YktLessonFrame =
  | { kind: 'connected' }
  | { kind: 'question_unlocked'; problemId: string; presentationId: string; limitSeconds: number; serverDt?: number; unlockedIds?: string[] }
  | { kind: 'presentation_changed'; presentationId: string }
  | { kind: 'called'; studentName: string }
  | { kind: 'lesson_finished' }
  | { kind: 'hello_snapshot'; presentationIds: string[]; unlockedIds: string[]; serverDt?: number };

export class YktSessionExpiredError extends Error {
  constructor(message = '雨课堂登录已失效，请重新扫码登录') {
    super(message);
    this.name = 'YktSessionExpiredError';
  }
}

export class YktLessonEntryError extends Error {
  constructor(
    public readonly issue: LessonEntryIssueCode,
    public readonly httpStatus: number,
    public readonly code: number | null,
    public readonly idIsString: boolean,
    public readonly detail: ValidationDetailCode | null,
    message: string,
  ) {
    super(message);
    this.name = 'YktLessonEntryError';
  }
}

export class YktActionError extends Error {
  constructor(
    public readonly httpStatus: number,
    public readonly code: number | null,
    public readonly detail: ValidationDetailCode | null,
    message: string,
  ) {
    super(message);
    this.name = 'YktActionError';
  }
}

export class YktNetworkError extends Error {
  constructor(
    message: string,
    public readonly status?: number,
    public readonly code?: number | null,
  ) {
    super(message);
    this.name = 'YktNetworkError';
  }
}
