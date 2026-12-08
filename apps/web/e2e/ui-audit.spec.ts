import { expect, test } from '@playwright/test';

const ADMIN_EMAIL = process.env.E2E_ADMIN_EMAIL || 'admin@example.com';
const ADMIN_PASSWORD = process.env.E2E_ADMIN_PASSWORD || 'ChangeMe123!';

test('full UI audit across login, overview, courses, messages, settings, and admin without overflow or console errors', async ({
  page,
}, testInfo) => {
  const consoleErrors: string[] = [];
  page.on('pageerror', (err) => consoleErrors.push(err.message));
  page.on('console', (msg) => {
    if (msg.type() === 'error') consoleErrors.push(msg.text());
  });

  // 1. Login screen renders cleanly
  await page.goto('/login');
  await expect(page.getByRole('button', { name: '立即登录' })).toBeVisible();

  const checkNoHorizontalOverflow = async () => {
    const overflow = await page.evaluate(() => {
      return document.documentElement.scrollWidth - document.documentElement.clientWidth;
    });
    expect(overflow, 'Page should have zero horizontal overflow').toBeLessThanOrEqual(2);
  };
  await checkNoHorizontalOverflow();

  // 2. Sign in as admin
  await page.getByLabel('邮箱地址').fill(ADMIN_EMAIL);
  await page.getByLabel('密码').fill(ADMIN_PASSWORD);
  await page.getByRole('button', { name: '立即登录' }).click();

  await expect(page.getByRole('heading', { name: '云端总览' })).toBeVisible({ timeout: 10_000 });
  await checkNoHorizontalOverflow();

  // 3. Courses page + Radix Dialog opens cleanly
  await page.goto('/courses');
  await expect(page.getByRole('heading', { name: '账号与课程' })).toBeVisible();
  await page.getByRole('button', { name: '绑定雨课堂' }).click();
  await expect(page.getByText('绑定雨课堂账号')).toBeVisible();
  await page.getByRole('button', { name: '关闭' }).click();
  await checkNoHorizontalOverflow();

  // 4. Messages & Homework tabs
  await page.goto('/messages');
  await expect(page.getByRole('heading', { name: '消息与作业' })).toBeVisible();
  await page.getByRole('tab', { name: /作业提醒/ }).click();
  await checkNoHorizontalOverflow();

  // 5. Settings page (rules, dnd-kit AI keys, push channels)
  await page.goto('/settings');
  await expect(page.getByRole('heading', { name: '规则与设置' })).toBeVisible();
  await expect(page.getByText(/拖拽排序自动回退/)).toBeVisible();
  await checkNoHorizontalOverflow();

  // 6. Admin console with Recharts & redeem generator
  await page.goto('/admin');
  await expect(page.getByRole('heading', { name: '管理员控制台' })).toBeVisible();
  await expect(page.getByText('平台资源分布图')).toBeVisible();
  await checkNoHorizontalOverflow();

  // Capture screenshot artifact for visual QA
  await page.screenshot({
    path: `test-results/admin-${testInfo.project.name}.png`,
    fullPage: true,
  });

  expect(consoleErrors, `Unexpected browser console errors: ${consoleErrors.join('; ')}`).toEqual([]);
});
