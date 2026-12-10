import { sql } from 'drizzle-orm';
import type { AppDb } from './index.js';

const MIGRATION_STATEMENTS = [
  `CREATE EXTENSION IF NOT EXISTS "pgcrypto";`,
  `CREATE TABLE IF NOT EXISTS users (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    email text NOT NULL,
    password_hash text NOT NULL,
    role text NOT NULL DEFAULT 'USER',
    status text NOT NULL DEFAULT 'ACTIVE',
    membership_expires_at timestamptz,
    max_ykt_accounts integer NOT NULL DEFAULT 1,
    max_concurrent_lessons integer NOT NULL DEFAULT 2,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS users_email_idx ON users (email);`,
  `CREATE TABLE IF NOT EXISTS system_settings (
    key text PRIMARY KEY,
    value_json jsonb NOT NULL,
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE TABLE IF NOT EXISTS redeem_codes (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    code_hash text NOT NULL,
    code_prefix text NOT NULL,
    type text NOT NULL,
    days integer NOT NULL DEFAULT 0,
    extra_slots integer NOT NULL DEFAULT 0,
    batch_note text NOT NULL DEFAULT '',
    status text NOT NULL DEFAULT 'UNUSED',
    used_by uuid REFERENCES users(id) ON DELETE SET NULL,
    used_at timestamptz,
    expires_at timestamptz,
    created_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS redeem_codes_hash_idx ON redeem_codes (code_hash);`,
  `CREATE INDEX IF NOT EXISTS redeem_codes_status_idx ON redeem_codes (status);`,
  `CREATE TABLE IF NOT EXISTS ykt_accounts (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    domain text NOT NULL,
    ykt_user_id text NOT NULL,
    display_name text NOT NULL,
    session_encrypted text NOT NULL,
    session_status text NOT NULL DEFAULT 'VALID',
    monitor_enabled boolean NOT NULL DEFAULT true,
    poll_interval_sec integer NOT NULL DEFAULT 30,
    last_poll_at timestamptz,
    last_error text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ykt_accounts_user_domain_uid_idx ON ykt_accounts (user_id, domain, ykt_user_id);`,
  `CREATE INDEX IF NOT EXISTS ykt_accounts_user_idx ON ykt_accounts (user_id);`,
  `CREATE TABLE IF NOT EXISTS ykt_courses (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    ykt_account_id uuid NOT NULL REFERENCES ykt_accounts(id) ON DELETE CASCADE,
    classroom_id text NOT NULL,
    course_name text NOT NULL,
    classroom_name text NOT NULL DEFAULT '',
    teacher_name text NOT NULL DEFAULT '',
    selected boolean NOT NULL DEFAULT true,
    rule_override_json jsonb,
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS ykt_courses_account_classroom_idx ON ykt_courses (ykt_account_id, classroom_id);`,
  `CREATE INDEX IF NOT EXISTS ykt_courses_account_idx ON ykt_courses (ykt_account_id);`,
  `CREATE TABLE IF NOT EXISTS user_settings (
    user_id uuid PRIMARY KEY REFERENCES users(id) ON DELETE CASCADE,
    global_rule_json jsonb NOT NULL,
    notification_prefs_json jsonb NOT NULL,
    push_channels_encrypted text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE TABLE IF NOT EXISTS user_ai_keys (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name text NOT NULL,
    provider text NOT NULL,
    base_url text NOT NULL DEFAULT '',
    model text NOT NULL,
    api_key_encrypted text NOT NULL,
    priority integer NOT NULL DEFAULT 0,
    enabled boolean NOT NULL DEFAULT true,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE INDEX IF NOT EXISTS user_ai_keys_user_idx ON user_ai_keys (user_id);`,
  `CREATE TABLE IF NOT EXISTS push_subscriptions (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    platform text NOT NULL,
    endpoint_hash text NOT NULL,
    subscription_encrypted text NOT NULL,
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS push_subscriptions_user_hash_idx ON push_subscriptions (user_id, endpoint_hash);`,
  `CREATE INDEX IF NOT EXISTS push_subscriptions_user_idx ON push_subscriptions (user_id);`,
  `CREATE TABLE IF NOT EXISTS lesson_events (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ykt_account_id uuid REFERENCES ykt_accounts(id) ON DELETE CASCADE,
    lesson_id text NOT NULL DEFAULT '',
    course_name text NOT NULL DEFAULT '',
    kind text NOT NULL,
    summary text NOT NULL,
    payload_json jsonb,
    created_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE INDEX IF NOT EXISTS lesson_events_user_created_idx ON lesson_events (user_id, created_at);`,
  `CREATE TABLE IF NOT EXISTS pending_answers (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ykt_account_id uuid NOT NULL REFERENCES ykt_accounts(id) ON DELETE CASCADE,
    lesson_id text NOT NULL,
    course_name text NOT NULL,
    problem_id text NOT NULL,
    problem_type integer NOT NULL,
    options_json jsonb NOT NULL DEFAULT '[]'::jsonb,
    max_choices integer NOT NULL DEFAULT 1,
    blanks_count integer NOT NULL DEFAULT 0,
    slide_cover_url text NOT NULL DEFAULT '',
    ai_answer_json jsonb,
    auto_fallback boolean NOT NULL DEFAULT false,
    deadline_at timestamptz,
    status text NOT NULL DEFAULT 'PENDING',
    result_note text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS pending_answers_account_lesson_problem_idx ON pending_answers (ykt_account_id, lesson_id, problem_id);`,
  `CREATE INDEX IF NOT EXISTS pending_answers_user_status_idx ON pending_answers (user_id, status);`,
  `CREATE TABLE IF NOT EXISTS homeworks (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ykt_account_id uuid NOT NULL REFERENCES ykt_accounts(id) ON DELETE CASCADE,
    classroom_id text NOT NULL,
    course_name text NOT NULL,
    hw_type text NOT NULL,
    hw_id text NOT NULL,
    leaf_id text NOT NULL DEFAULT '',
    title text NOT NULL,
    content_summary text NOT NULL DEFAULT '',
    deadline_at timestamptz,
    content_hash text NOT NULL,
    last_notified_hash text NOT NULL DEFAULT '',
    detail_url text NOT NULL DEFAULT '',
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS homeworks_account_hw_idx ON homeworks (ykt_account_id, hw_type, hw_id);`,
  `CREATE INDEX IF NOT EXISTS homeworks_user_deadline_idx ON homeworks (user_id, deadline_at);`,
  `CREATE TABLE IF NOT EXISTS courseware_archives (
    id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
    user_id uuid NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    ykt_account_id uuid NOT NULL REFERENCES ykt_accounts(id) ON DELETE CASCADE,
    classroom_id text NOT NULL DEFAULT '',
    course_name text NOT NULL,
    source_type text NOT NULL,
    source_id text NOT NULL,
    title text NOT NULL,
    slide_count integer NOT NULL DEFAULT 0,
    problem_count integer NOT NULL DEFAULT 0,
    slides_json jsonb NOT NULL DEFAULT '[]'::jsonb,
    captured_at timestamptz NOT NULL DEFAULT now(),
    updated_at timestamptz NOT NULL DEFAULT now()
  );`,
  `CREATE UNIQUE INDEX IF NOT EXISTS courseware_archives_account_source_idx ON courseware_archives (ykt_account_id, source_type, source_id);`,
  `CREATE INDEX IF NOT EXISTS courseware_archives_user_updated_idx ON courseware_archives (user_id, updated_at);`,
];

export async function runMigrations(db: AppDb): Promise<void> {
  for (const stmt of MIGRATION_STATEMENTS) {
    try {
      await db.execute(sql.raw(stmt));
    } catch (err) {
      // PGlite built-in gen_random_uuid() works without pgcrypto extension
      if (stmt.includes('pgcrypto')) continue;
      throw err;
    }
  }
}
