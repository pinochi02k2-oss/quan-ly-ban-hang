import { expect, test, type Page } from '@playwright/test';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- reason: Playwright loads e2e files as CommonJS; this reuses the compiled API code (CJS) instead of duplicating it.
const { totp, base32Decode } = require('../../api/dist/shared/infrastructure/security/totp.js') as {
  totp: (secret: Buffer, nowMs: number) => string;
  base32Decode: (s: string) => Buffer;
};

const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} missing (set by global-setup)`);
  return v;
};

async function passwordStep(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Mã shop').fill(env('E2E_TENANT'));
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
}

test('E2E-01 wrong password shows a generic error and no session', async ({ page }) => {
  await passwordStep(page, env('E2E_STAFF_EMAIL'), 'wrong-password-123');
  await expect(page.getByTestId('form-error')).toHaveText('Email, mật khẩu hoặc mã shop không đúng.');
  await page.goto('/app');
  await expect(page).toHaveURL(/\/login$/);
});

test('E2E-02 order staff: password login, role-based navigation, hidden page still refused by the API', async ({ page, context }) => {
  await passwordStep(page, env('E2E_STAFF_EMAIL'), env('E2E_STAFF_PASSWORD'));
  await expect(page).toHaveURL(/\/app$/);
  const nav = page.getByTestId('main-nav');
  await expect(nav.getByRole('link', { name: 'Tổng quan' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Thành viên & vai trò' })).toHaveCount(0);
  await expect(page.getByTestId('dashboard')).toHaveCount(0); // order staff have no analytics.read
  await page.goto('/app/members');
  await expect(page.getByTestId('page-forbidden')).toContainText('không có quyền');

  const cookies = await context.cookies();
  const at = cookies.find((c) => c.name === 'lsc_at');
  expect(at?.httpOnly).toBe(true);
  expect(at?.sameSite).toBe('Strict');
  expect(await page.evaluate(() => document.cookie)).not.toContain('lsc_at');

  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await expect(page).toHaveURL(/\/login$/);
});

test('E2E-03 shop owner: forced 2FA enrollment, then full navigation and member list', async ({ page }) => {
  await passwordStep(page, env('E2E_OWNER_EMAIL'), env('E2E_OWNER_PASSWORD'));
  await expect(page.getByTestId('login-step-enroll')).toBeVisible();
  const secret = (await page.getByTestId('totp-secret').innerText()).trim();
  await page.getByLabel('Mã xác thực 6 số').fill(totp(base32Decode(secret), Date.now()));
  await page.getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page).toHaveURL(/\/app$/);

  await expect(page.getByTestId('dashboard')).toBeVisible(); // FR-ANA-1 for the owner
  await expect(page.getByTestId('dash-cod')).toContainText('₫');
  const nav = page.getByTestId('main-nav');
  await expect(nav.getByRole('link', { name: 'Thành viên & vai trò' })).toBeVisible();
  await expect(nav.getByRole('link', { name: 'Nhật ký kiểm toán' })).toBeVisible();
  await nav.getByRole('link', { name: 'Thành viên & vai trò' }).click();
  await expect(page.getByTestId('members-table').getByRole('row')).toHaveCount(6); // header + owner, staff, builder, manager, finance (approval flow users)
  await nav.getByRole('link', { name: 'Nhật ký kiểm toán' }).click();
  await expect(page.getByTestId('audit-verify')).toContainText('toàn vẹn');

  // A second login now requires the TOTP challenge (enrollment is not offered again).
  await page.getByRole('button', { name: 'Đăng xuất' }).click();
  await passwordStep(page, env('E2E_OWNER_EMAIL'), env('E2E_OWNER_PASSWORD'));
  await expect(page.getByTestId('login-step-mfa')).toBeVisible();
});
