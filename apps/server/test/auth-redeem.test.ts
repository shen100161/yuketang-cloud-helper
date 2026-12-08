import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { buildApp, type BuiltServer } from '../src/app.js';
import { loadConfig } from '../src/config.js';

describe('Auth, Invite Policy, Redeem Codes & Concurrency', () => {
  let server: BuiltServer;

  beforeEach(async () => {
    const config = loadConfig({
      NODE_ENV: 'test',
      ENABLE_WORKER: 'false',
      ADMIN_EMAIL: 'admin@test.local',
      ADMIN_PASSWORD: 'AdminPassword123!',
    });
    server = await buildApp({ config, inMemoryDb: true, disableRateLimit: true });
  });

  afterEach(async () => {
    await server.close();
  });

  it('registers user, enforces invite policy, and prevents concurrent double-redeem', async () => {
    // 1. 管理员登录
    const adminLogin = await server.app.inject({
      method: 'POST',
      url: '/api/auth/login',
      payload: { email: 'admin@test.local', password: 'AdminPassword123!' },
    });
    expect(adminLogin.statusCode).toBe(200);
    const adminToken = adminLogin.json().accessToken as string;

    // 2. 开启邀请码注册策略
    const policyRes = await server.app.inject({
      method: 'PUT',
      url: '/api/admin/policy',
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: {
        allowRegister: true,
        requireInviteCode: true,
        inviteCodes: ['INVITE-2026'],
        announcement: '欢迎测试',
        minPollIntervalSec: 20,
      },
    });
    expect(policyRes.statusCode).toBe(200);

    // 3. 无邀请码注册应被拒
    const badReg = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'student@test.local', password: 'Password123!' },
    });
    expect(badReg.statusCode).toBe(403);

    // 4. 正确邀请码注册成功
    const okReg = await server.app.inject({
      method: 'POST',
      url: '/api/auth/register',
      payload: { email: 'student@test.local', password: 'Password123!', inviteCode: 'INVITE-2026' },
    });
    expect(okReg.statusCode).toBe(201);
    const studentToken = okReg.json().accessToken as string;

    // 5. 管理员生成 1 张组合卡（+30天 +2槽位）
    const genRes = await server.app.inject({
      method: 'POST',
      url: '/api/admin/redeem-codes/generate',
      headers: { Authorization: `Bearer ${adminToken}` },
      payload: { type: 'BUNDLE', count: 1, days: 30, extraSlots: 2, batchNote: '测试组合卡' },
    });
    expect(genRes.statusCode).toBe(201);
    const plainCode = (genRes.json().plainCodes as string[])[0]!;

    // 6. 并发 5 次同时核销同一张卡密：必须且只能成功 1 次！
    const attempts = await Promise.all(
      Array.from({ length: 5 }, () =>
        server.app.inject({
          method: 'POST',
          url: '/api/redeem',
          headers: { Authorization: `Bearer ${studentToken}` },
          payload: { code: plainCode },
        }),
      ),
    );

    const successes = attempts.filter((r) => r.statusCode === 200);
    const failures = attempts.filter((r) => r.statusCode === 400);
    expect(successes).toHaveLength(1);
    expect(failures).toHaveLength(4);

    // 7. 验证槽位确切只增加了 +2（默认 1 -> 3）
    const meRes = await server.app.inject({
      method: 'GET',
      url: '/api/auth/me',
      headers: { Authorization: `Bearer ${studentToken}` },
    });
    expect(meRes.json().maxYktAccounts).toBe(3);
  });
});
