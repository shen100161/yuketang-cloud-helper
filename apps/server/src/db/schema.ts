import {
  boolean,
  index,
  integer,
  jsonb,
  pgTable,
  text,
  timestamp,
  uniqueIndex,
  uuid,
} from 'drizzle-orm/pg-core';
import type { CourseRule, NotificationPrefs } from '@ykt/shared';

export const users = pgTable(
  'users',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    email: text('email').notNull(),
    passwordHash: text('password_hash').notNull(),
    role: text('role').$type<'USER' | 'ADMIN'>().notNull().default('USER'),
    status: text('status').$type<'ACTIVE' | 'DISABLED'>().notNull().default('ACTIVE'),
    membershipExpiresAt: timestamp('membership_expires_at', { withTimezone: true }),
    maxYktAccounts: integer('max_ykt_accounts').notNull().default(1),
    maxConcurrentLessons: integer('max_concurrent_lessons').notNull().default(2),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [uniqueIndex('users_email_idx').on(t.email)],
);

export const systemSettings = pgTable('system_settings', {
  key: text('key').primaryKey(),
  valueJson: jsonb('value_json').$type<Record<string, unknown>>().notNull(),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const redeemCodes = pgTable(
  'redeem_codes',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    codeHash: text('code_hash').notNull(),
    codePrefix: text('code_prefix').notNull(),
    type: text('type').$type<'DURATION' | 'SLOT' | 'BUNDLE'>().notNull(),
    days: integer('days').notNull().default(0),
    extraSlots: integer('extra_slots').notNull().default(0),
    batchNote: text('batch_note').notNull().default(''),
    status: text('status').$type<'UNUSED' | 'USED' | 'REVOKED'>().notNull().default('UNUSED'),
    usedBy: uuid('used_by').references(() => users.id, { onDelete: 'set null' }),
    usedAt: timestamp('used_at', { withTimezone: true }),
    expiresAt: timestamp('expires_at', { withTimezone: true }),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('redeem_codes_hash_idx').on(t.codeHash),
    index('redeem_codes_status_idx').on(t.status),
  ],
);

export const yktAccounts = pgTable(
  'ykt_accounts',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    domain: text('domain').notNull(),
    yktUserId: text('ykt_user_id').notNull(),
    displayName: text('display_name').notNull(),
    sessionEncrypted: text('session_encrypted').notNull(),
    sessionStatus: text('session_status').$type<'VALID' | 'EXPIRED'>().notNull().default('VALID'),
    monitorEnabled: boolean('monitor_enabled').notNull().default(true),
    pollIntervalSec: integer('poll_interval_sec').notNull().default(30),
    lastPollAt: timestamp('last_poll_at', { withTimezone: true }),
    lastError: text('last_error').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ykt_accounts_user_domain_uid_idx').on(t.userId, t.domain, t.yktUserId),
    index('ykt_accounts_user_idx').on(t.userId),
  ],
);

export const yktCourses = pgTable(
  'ykt_courses',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    yktAccountId: uuid('ykt_account_id')
      .notNull()
      .references(() => yktAccounts.id, { onDelete: 'cascade' }),
    classroomId: text('classroom_id').notNull(),
    courseName: text('course_name').notNull(),
    classroomName: text('classroom_name').notNull().default(''),
    teacherName: text('teacher_name').notNull().default(''),
    selected: boolean('selected').notNull().default(true),
    ruleOverrideJson: jsonb('rule_override_json').$type<Partial<CourseRule> | null>(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('ykt_courses_account_classroom_idx').on(t.yktAccountId, t.classroomId),
    index('ykt_courses_account_idx').on(t.yktAccountId),
  ],
);

export const userSettings = pgTable('user_settings', {
  userId: uuid('user_id')
    .primaryKey()
    .references(() => users.id, { onDelete: 'cascade' }),
  globalRuleJson: jsonb('global_rule_json').$type<CourseRule>().notNull(),
  notificationPrefsJson: jsonb('notification_prefs_json').$type<NotificationPrefs>().notNull(),
  pushChannelsEncrypted: text('push_channels_encrypted').notNull().default(''),
  updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
});

export const userAiKeys = pgTable(
  'user_ai_keys',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    name: text('name').notNull(),
    provider: text('provider').$type<'DEEPSEEK' | 'QWEN' | 'GEMINI' | 'OPENAI_COMPAT'>().notNull(),
    baseUrl: text('base_url').notNull().default(''),
    model: text('model').notNull(),
    apiKeyEncrypted: text('api_key_encrypted').notNull(),
    priority: integer('priority').notNull().default(0),
    enabled: boolean('enabled').notNull().default(true),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [index('user_ai_keys_user_idx').on(t.userId)],
);

export const pushSubscriptions = pgTable(
  'push_subscriptions',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    platform: text('platform').$type<'WEB_PUSH' | 'ANDROID'>().notNull(),
    endpointHash: text('endpoint_hash').notNull(),
    subscriptionEncrypted: text('subscription_encrypted').notNull(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('push_subscriptions_user_hash_idx').on(t.userId, t.endpointHash),
    index('push_subscriptions_user_idx').on(t.userId),
  ],
);

export const lessonEvents = pgTable(
  'lesson_events',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    yktAccountId: uuid('ykt_account_id').references(() => yktAccounts.id, { onDelete: 'cascade' }),
    lessonId: text('lesson_id').notNull().default(''),
    courseName: text('course_name').notNull().default(''),
    kind: text('kind').notNull(),
    summary: text('summary').notNull(),
    payloadJson: jsonb('payload_json').$type<Record<string, unknown>>(),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    index('lesson_events_user_created_idx').on(t.userId, t.createdAt),
  ],
);

export const pendingAnswers = pgTable(
  'pending_answers',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    yktAccountId: uuid('ykt_account_id')
      .notNull()
      .references(() => yktAccounts.id, { onDelete: 'cascade' }),
    lessonId: text('lesson_id').notNull(),
    courseName: text('course_name').notNull(),
    problemId: text('problem_id').notNull(),
    problemType: integer('problem_type').notNull(),
    optionsJson: jsonb('options_json').$type<string[]>().notNull().default([]),
    maxChoices: integer('max_choices').notNull().default(1),
    blanksCount: integer('blanks_count').notNull().default(0),
    slideCoverUrl: text('slide_cover_url').notNull().default(''),
    aiAnswerJson: jsonb('ai_answer_json').$type<{
      choices?: string[];
      text?: string;
      blanks?: string[];
      confidence?: number;
      reasoning?: string;
      provider?: string;
    } | null>(),
    autoFallback: boolean('auto_fallback').notNull().default(false),
    deadlineAt: timestamp('deadline_at', { withTimezone: true }),
    status: text('status')
      .$type<'PENDING' | 'SUBMITTED' | 'SKIPPED' | 'EXPIRED' | 'FAILED'>()
      .notNull()
      .default('PENDING'),
    resultNote: text('result_note').notNull().default(''),
    createdAt: timestamp('created_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('pending_answers_account_lesson_problem_idx').on(
      t.yktAccountId,
      t.lessonId,
      t.problemId,
    ),
    index('pending_answers_user_status_idx').on(t.userId, t.status),
  ],
);

export const homeworks = pgTable(
  'homeworks',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    yktAccountId: uuid('ykt_account_id')
      .notNull()
      .references(() => yktAccounts.id, { onDelete: 'cascade' }),
    classroomId: text('classroom_id').notNull(),
    courseName: text('course_name').notNull(),
    hwType: text('hw_type').$type<'QUIZ' | 'EXERCISE'>().notNull(),
    hwId: text('hw_id').notNull(),
    leafId: text('leaf_id').notNull().default(''),
    title: text('title').notNull(),
    contentSummary: text('content_summary').notNull().default(''),
    deadlineAt: timestamp('deadline_at', { withTimezone: true }),
    contentHash: text('content_hash').notNull(),
    lastNotifiedHash: text('last_notified_hash').notNull().default(''),
    detailUrl: text('detail_url').notNull().default(''),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('homeworks_account_hw_idx').on(t.yktAccountId, t.hwType, t.hwId),
    index('homeworks_user_deadline_idx').on(t.userId, t.deadlineAt),
  ],
);

export interface CoursewareSlideEntry {
  index: number;
  cover: string;
  hasProblem: boolean;
  problemType?: number;
}

export const coursewareArchives = pgTable(
  'courseware_archives',
  {
    id: uuid('id').defaultRandom().primaryKey(),
    userId: uuid('user_id')
      .notNull()
      .references(() => users.id, { onDelete: 'cascade' }),
    yktAccountId: uuid('ykt_account_id')
      .notNull()
      .references(() => yktAccounts.id, { onDelete: 'cascade' }),
    classroomId: text('classroom_id').notNull().default(''),
    courseName: text('course_name').notNull(),
    sourceType: text('source_type')
      .$type<'LESSON_LIVE' | 'LESSON_HISTORY' | 'COURSEWARE_PUSH'>()
      .notNull(),
    sourceId: text('source_id').notNull(),
    title: text('title').notNull(),
    slideCount: integer('slide_count').notNull().default(0),
    problemCount: integer('problem_count').notNull().default(0),
    slidesJson: jsonb('slides_json').$type<CoursewareSlideEntry[]>().notNull().default([]),
    capturedAt: timestamp('captured_at', { withTimezone: true }).notNull().defaultNow(),
    updatedAt: timestamp('updated_at', { withTimezone: true }).notNull().defaultNow(),
  },
  (t) => [
    uniqueIndex('courseware_archives_account_source_idx').on(
      t.yktAccountId,
      t.sourceType,
      t.sourceId,
    ),
    index('courseware_archives_user_updated_idx').on(t.userId, t.updatedAt),
  ],
);
