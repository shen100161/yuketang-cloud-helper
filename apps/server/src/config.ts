import path from 'node:path';

export interface AppConfig {
  port: number;
  host: string;
  nodeEnv: string;
  publicOrigin: string;
  databaseUrl: string;
  pgliteDir: string;
  redisUrl: string;
  jwtSecret: string;
  masterEncryptionKey: string;
  adminEmail: string;
  adminPassword: string;
  vapidPublicKey: string;
  vapidPrivateKey: string;
  vapidSubject: string;
  smtpHost: string;
  smtpPort: number;
  smtpUser: string;
  smtpPass: string;
  smtpFrom: string;
  proxyPoolUrl: string;
  enableWorker: boolean;
  minPollIntervalSec: number;
  homeworkSyncIntervalSec: number;
  eventRetentionDays: number;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const nodeEnv = env.NODE_ENV ?? 'development';
  const jwtSecret =
    env.JWT_SECRET?.trim() ||
    (nodeEnv === 'production' ? '' : 'dev-only-jwt-secret-change-in-production-32bytes');
  const masterEncryptionKey =
    env.MASTER_ENCRYPTION_KEY?.trim() ||
    (nodeEnv === 'production'
      ? ''
      : '0123456789abcdef0123456789abcdef0123456789abcdef0123456789abcdef');

  if (nodeEnv === 'production') {
    if (jwtSecret.length < 32) {
      throw new Error('生产环境必须配置不少于 32 字符的 JWT_SECRET');
    }
    if (masterEncryptionKey.length < 32) {
      throw new Error('生产环境必须配置不少于 32 字符的 MASTER_ENCRYPTION_KEY');
    }
  }

  return {
    port: Number(env.PORT ?? 8787),
    host: env.HOST ?? '0.0.0.0',
    nodeEnv,
    publicOrigin: env.PUBLIC_ORIGIN ?? 'http://localhost:5173',
    databaseUrl: env.DATABASE_URL?.trim() ?? '',
    pgliteDir: env.PGLITE_DIR?.trim() || path.resolve(process.cwd(), 'data/pglite'),
    redisUrl: env.REDIS_URL?.trim() ?? '',
    jwtSecret,
    masterEncryptionKey,
    adminEmail: (env.ADMIN_EMAIL?.trim() || 'admin@example.com').toLowerCase(),
    adminPassword: env.ADMIN_PASSWORD?.trim() || 'ChangeMe123!',
    vapidPublicKey: env.VAPID_PUBLIC_KEY?.trim() ?? '',
    vapidPrivateKey: env.VAPID_PRIVATE_KEY?.trim() ?? '',
    vapidSubject: env.VAPID_SUBJECT?.trim() || 'mailto:admin@example.com',
    smtpHost: env.SMTP_HOST?.trim() ?? '',
    smtpPort: Number(env.SMTP_PORT ?? 465),
    smtpUser: env.SMTP_USER?.trim() ?? '',
    smtpPass: env.SMTP_PASS?.trim() ?? '',
    smtpFrom: env.SMTP_FROM?.trim() ?? '',
    proxyPoolUrl: env.PROXY_POOL_URL?.trim() ?? '',
    enableWorker: (env.ENABLE_WORKER ?? 'true').toLowerCase() !== 'false',
    minPollIntervalSec: Math.max(15, Number(env.MIN_POLL_INTERVAL_SEC ?? 20)),
    homeworkSyncIntervalSec: Math.max(60, Number(env.HOMEWORK_SYNC_INTERVAL_SEC ?? 600)),
    eventRetentionDays: Math.max(1, Number(env.EVENT_RETENTION_DAYS ?? 30)),
  };
}
