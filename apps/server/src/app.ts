import fs from 'node:fs';
import path from 'node:path';
import cors from '@fastify/cors';
import rateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import websocket from '@fastify/websocket';
import { DEFAULT_COURSE_RULE, DEFAULT_NOTIFICATION_PREFS } from '@ykt/shared';
import { eq } from 'drizzle-orm';
import Fastify, { type FastifyInstance } from 'fastify';
import { MultiProviderAiClient, type AiSolver } from './ai/client.js';
import { createEventBus, type EventBus } from './bus/event-bus.js';
import { loadConfig, type AppConfig } from './config.js';
import { createDatabase, type DatabaseHandle } from './db/index.js';
import { runMigrations } from './db/migrate.js';
import { systemSettings, userSettings, users } from './db/schema.js';
import { CloudMonitorManager } from './engine/monitor-manager.js';
import { NotificationDispatcher } from './engine/notifier.js';
import { registerAdminRoutes } from './routes/admin.js';
import { registerAuthRoutes } from './routes/auth.js';
import { registerClassroomRoutes } from './routes/classroom.js';
import { registerCoursewareRoutes } from './routes/courseware.js';
import { DEFAULT_REG_POLICY, type AppContext } from './routes/helpers.js';
import { registerSettingsRoutes } from './routes/settings.js';
import { registerWsRoute } from './routes/ws.js';
import { bindOrUpdateYktAccount, registerYktRoutes } from './routes/ykt.js';
import { SecretBox } from './security/crypto.js';
import { JwtService } from './security/jwt.js';
import { hashPassword } from './security/password.js';
import { YuketangHttpClient, type YuketangClientOptions } from './yuketang/client.js';
import { QrLoginManager } from './yuketang/qr-login.js';

export interface BuildAppOptions {
  config?: AppConfig;
  inMemoryDb?: boolean;
  yktClientOptions?: YuketangClientOptions;
  aiSolver?: AiSolver;
  eventBus?: EventBus;
  disableRateLimit?: boolean;
}

export interface BuiltServer {
  app: FastifyInstance;
  ctx: AppContext;
  dbHandle: DatabaseHandle;
  close(): Promise<void>;
}

export async function buildApp(options: BuildAppOptions = {}): Promise<BuiltServer> {
  const config = options.config ?? loadConfig();
  const dbHandle = await createDatabase({
    databaseUrl: options.inMemoryDb ? '' : config.databaseUrl,
    pgliteDir: config.pgliteDir,
    inMemory: options.inMemoryDb,
  });

  await runMigrations(dbHandle.db);

  // 初始化默认系统策略和首个管理员账号
  const policyRows = await dbHandle.db
    .select({ key: systemSettings.key })
    .from(systemSettings)
    .where(eq(systemSettings.key, 'registration_policy'))
    .limit(1);
  if (!policyRows[0]) {
    await dbHandle.db.insert(systemSettings).values({
      key: 'registration_policy',
      valueJson: DEFAULT_REG_POLICY as unknown as Record<string, unknown>,
    });
  }

  const adminRows = await dbHandle.db
    .select({ id: users.id })
    .from(users)
    .where(eq(users.role, 'ADMIN'))
    .limit(1);
  if (!adminRows[0] && config.adminEmail && config.adminPassword) {
    const inserted = await dbHandle.db
      .insert(users)
      .values({
        email: config.adminEmail,
        passwordHash: await hashPassword(config.adminPassword),
        role: 'ADMIN',
        status: 'ACTIVE',
        membershipExpiresAt: new Date(Date.now() + 3650 * 24 * 3600 * 1000),
        maxYktAccounts: 10,
        maxConcurrentLessons: 10,
      })
      .returning({ id: users.id });
    await dbHandle.db.insert(userSettings).values({
      userId: inserted[0]!.id,
      globalRuleJson: DEFAULT_COURSE_RULE,
      notificationPrefsJson: DEFAULT_NOTIFICATION_PREFS,
      pushChannelsEncrypted: '',
    });
  }

  const secretBox = new SecretBox(config.masterEncryptionKey);
  const jwt = new JwtService(config.jwtSecret);
  const eventBus = options.eventBus ?? createEventBus(config.redisUrl);
  const yktClient = new YuketangHttpClient(options.yktClientOptions);
  const aiSolver = options.aiSolver ?? new MultiProviderAiClient();
  const notifier = new NotificationDispatcher(dbHandle.db, secretBox, eventBus, config);
  const monitor = new CloudMonitorManager(
    dbHandle.db,
    secretBox,
    yktClient,
    aiSolver,
    notifier,
    eventBus,
    config,
  );

  // 延迟构造上下文，供 QrLoginManager 回调复用 bindOrUpdateYktAccount
  const ctx = {
    config,
    db: dbHandle.db,
    secretBox,
    jwt,
    eventBus,
    yktClient,
    aiSolver,
    notifier,
    monitor,
  } as AppContext;

  ctx.qrLoginManager = new QrLoginManager(yktClient, async (userId, profile) => {
    const userRows = await dbHandle.db.select().from(users).where(eq(users.id, userId)).limit(1);
    const maxSlots = userRows[0]?.maxYktAccounts ?? 1;
    await bindOrUpdateYktAccount(ctx, userId, maxSlots, profile);
  });

  const app = Fastify({
    logger: config.nodeEnv === 'test' ? false : { level: 'info', redact: ['req.headers.authorization', 'req.headers.cookie'] },
    bodyLimit: 2 * 1024 * 1024,
  });

  await app.register(cors, {
    origin: true,
    credentials: true,
  });

  if (!options.disableRateLimit) {
    await app.register(rateLimit, {
      max: 180,
      timeWindow: '1 minute',
    });
  }

  await app.register(websocket);

  app.get('/api/health', async () => ({
    ok: true,
    dbDriver: dbHandle.driver,
    workerEnabled: config.enableWorker,
    uptimeSec: Math.round(process.uptime()),
  }));

  registerAuthRoutes(app, ctx);
  registerYktRoutes(app, ctx);
  registerSettingsRoutes(app, ctx);
  registerClassroomRoutes(app, ctx);
  registerCoursewareRoutes(app, ctx);
  registerAdminRoutes(app, ctx);
  registerWsRoute(app, ctx);

  // 生产镜像中如果内置了构建好的前端 dist，自动托管并处理 SPA 回退
  const webDistDir = path.resolve(process.cwd(), 'apps/web/dist');
  const altWebDistDir = path.resolve(process.cwd(), '../web/dist');
  const staticRoot = fs.existsSync(webDistDir)
    ? webDistDir
    : fs.existsSync(altWebDistDir)
      ? altWebDistDir
      : null;

  if (staticRoot) {
    await app.register(fastifyStatic, {
      root: staticRoot,
      prefix: '/',
      wildcard: false,
    });
    app.setNotFoundHandler((req, reply) => {
      if (req.url.startsWith('/api/') || req.url.startsWith('/ws')) {
        return reply.code(404).send({ error: '接口不存在' });
      }
      return reply.sendFile('index.html');
    });
  }

  if (config.enableWorker) {
    monitor.start();
  }

  return {
    app,
    ctx,
    dbHandle,
    async close() {
      monitor.stop();
      ctx.qrLoginManager.closeAll();
      await app.close();
      await eventBus.close();
      await dbHandle.close();
    },
  };
}
