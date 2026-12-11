import { spawn, type ChildProcess } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import path from 'node:path';
import { expect, request, test, type APIRequestContext, type Page } from '@playwright/test';
import pg from 'pg';

// eslint-disable-next-line @typescript-eslint/no-require-imports -- reason: Playwright loads e2e files as CommonJS; this reuses the compiled API code (CJS) instead of duplicating it.
const { totp, base32Decode } = require('../../api/dist/shared/infrastructure/security/totp.js') as {
  totp: (secret: Buffer, nowMs: number) => string;
  base32Decode: (s: string) => Buffer;
};

// eslint-disable-next-line @typescript-eslint/no-require-imports -- reason: same; the guard reads the handshake and builds the environment of the run.
const guard = require('../../api/dist/shared/infrastructure/e2e-guard.js') as {
  readHandshake: (file: string | undefined) => unknown;
  apiEnvironment: (handshake: unknown, file: string, port: number, parent: NodeJS.ProcessEnv) => Record<string, string>;
};

/**
 * E2E-04/05 (7.7): livestream → consolidation → version + File A/B → approval request (all by the real
 * outbox worker) → a shop manager reviews the snapshot in the browser and approves; order staff can only look.
 * Data is prepared through the public API by a second owner, exactly as a shop would, on a SIMULATED
 * channel: the Phase 7 gate demo ("simulated data clearly marked") — the version, the page and the files carry the banner.
 */
const env = (k: string) => {
  const v = process.env[k];
  if (!v) throw new Error(`${k} missing (set by global-setup)`);
  return v;
};
const API = 'http://localhost:3000/api/v1/';

let worker: ChildProcess | undefined;
let api: APIRequestContext;
let live: { id: string; title: string; batchId: string };
let builderAuth: Record<string, string>;
let shippingAccountId: string;

async function apiLogin(email: string, password: string): Promise<string> {
  const r = await api.post('auth/login', { data: { email, password, tenant: env('E2E_TENANT') } });
  const body = (await r.json()) as { status: string; accessToken: string };
  if (body.status === 'ok') return body.accessToken;
  if (body.status !== 'mfa_enrollment_required') throw new Error(`unexpected login status ${body.status}`);
  const auth = { Authorization: `Bearer ${body.accessToken}` };
  const enroll = (await (await api.post('auth/mfa/enroll', { headers: auth })).json()) as { secret: string };
  const act = await api.post('auth/mfa/activate', { headers: auth, data: { code: totp(base32Decode(enroll.secret), Date.now()) } });
  expect(act.status()).toBe(200);
  return ((await act.json()) as { accessToken: string }).accessToken;
}

const totpSecrets = new Map<string, string>();
const totpSteps = new Map<string, number>();

/** First login enrolls 2FA (the secret is kept for this run); later logins answer the TOTP challenge. */
async function enrollOrLogin(page: Page, email: string, password: string) {
  const secret = totpSecrets.get(email);
  if (!secret) return enrollInBrowser(page, email, password);
  await page.goto('/login');
  await page.getByLabel('Mã shop').fill(env('E2E_TENANT'));
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page.getByTestId('login-step-mfa')).toBeVisible();
  // A code is accepted once per user and 30-second step (replay protection): wait for the next step if the
  // last enrollment or login of this user already used the current one.
  if (totpSteps.get(email) === Math.floor(Date.now() / 30_000)) await page.waitForTimeout(30_000 - (Date.now() % 30_000) + 500);
  totpSteps.set(email, Math.floor(Date.now() / 30_000));
  await page.getByLabel('Mã xác thực 6 số').fill(totp(base32Decode(secret), Date.now()));
  await page.getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page).toHaveURL(/\/app$/);
}

async function enrollInBrowser(page: Page, email: string, password: string) {
  await page.goto('/login');
  await page.getByLabel('Mã shop').fill(env('E2E_TENANT'));
  await page.getByLabel('Email').fill(email);
  await page.getByLabel('Mật khẩu').fill(password);
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page.getByTestId('login-step-enroll')).toBeVisible();
  const secret = (await page.getByTestId('totp-secret').innerText()).trim();
  totpSecrets.set(email, secret);
  totpSteps.set(email, Math.floor(Date.now() / 30_000));
  await page.getByLabel('Mã xác thực 6 số').fill(totp(base32Decode(secret), Date.now()));
  await page.getByRole('button', { name: 'Xác nhận' }).click();
  await expect(page).toHaveURL(/\/app$/);
}

test.beforeAll(async () => {
  test.setTimeout(120_000);
  // The outbox worker turns `livestream.ended` into consolidation, a version, files and the approval request.
  // Through the guard, like the API (ADR-018 D8.4): it checks the marker of the database before worker.js is loaded, and
  // the worker gets the environment of the handshake (lsc_app, the secrets), not the environment of this process.
  const handshakeFile = env('LSC_E2E_HANDSHAKE');
  const handshake = guard.readHandshake(handshakeFile);
  worker = spawn(process.execPath, [path.resolve(__dirname, '../../api/dist/shared/infrastructure/e2e-guard.js'), 'worker'], {
    env: guard.apiEnvironment(handshake, handshakeFile, 3000, process.env) as NodeJS.ProcessEnv,
    stdio: 'inherit',
  });
  api = await request.newContext({ baseURL: API });
  const builder = { Authorization: `Bearer ${await apiLogin(env('E2E_BUILDER_EMAIL'), env('E2E_BUILDER_PASSWORD'))}` };
  builderAuth = builder;
  const staff = { Authorization: `Bearer ${await apiLogin(env('E2E_STAFF_EMAIL'), env('E2E_STAFF_PASSWORD'))}` };
  const post = async <T>(url: string, data: unknown, headers: Record<string, string> = builder): Promise<T> => {
    const r = await api.post(url, { headers, data });
    expect(r.ok(), `${url}: ${r.status()} ${await r.text()}`).toBe(true);
    return (await r.json()) as T;
  };
  const sfx = randomUUID().slice(0, 6);
  const account = await post<{ id: string }>('social-accounts', // Only platform accounts can be simulated (a MANUAL account is real by definition: MANUAL_ACCOUNTS_ARE_REAL).
  // The webhook secret is a per-run test value; no webhook is sent in this test.
  {
    platform: 'FACEBOOK_PAGE',
    externalId: `e2e-sim-${sfx}`,
    displayName: 'Trang mô phỏng E2E',
    simulated: true,
    webhookSecret: randomUUID() + randomUUID(),
  });
  const product = await post<{ id: string }>('products', { name: `Áo E2E ${sfx}`, variants: [{ sku: `AO-${sfx}`, price: '500000', sellableQty: 10 }] });
  const title = `Live duyệt E2E ${sfx}`;
  const ls = await post<{ id: string }>('livestreams', { socialAccountId: account.id, title });
  await post(`livestreams/${ls.id}/items`, { liveCode: 'A12', productId: product.id });
  await post(`livestreams/${ls.id}/start`, {});
  await post(
    `livestreams/${ls.id}/comments/import`,
    { comments: ['paid', 'deposit', 'unpaid'].map((a, i) => ({ platformCommentId: `${a}-${sfx}`, authorPlatformId: `${a}-${sfx}`, authorName: a, text: 'A12', platformCreatedAt: new Date(Date.now() - 60_000 + i * 1000).toISOString() })) },
    { ...builder, 'Idempotency-Key': randomUUID() },
  );
  const db = new pg.Client({ connectionString: env('DATABASE_ADMIN_URL') });
  await db.connect();
  const orderOf = async (author: string) =>
    (
      await db.query<{ id: string; customer_id: string }>(
        'SELECT DISTINCT o.id, o.customer_id FROM orders o JOIN order_items oi ON oi.order_id = o.id JOIN live_comments lc ON lc.order_item_id = oi.id WHERE o.livestream_id = $1 AND lc.author_platform_id = $2',
        [ls.id, author],
      )
    ).rows[0]!;
  const paid = await orderOf(`paid-${sfx}`);
  const deposit = await orderOf(`deposit-${sfx}`);
  await db.end();
  for (const o of [paid, deposit]) {
    const addr = await post<{ id: string }>(`customers/${o.customer_id}/addresses`, { recipientName: 'Người nhận E2E', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' });
    const v = ((await (await api.get(`orders/${o.id}`, { headers: builder })).json()) as { version: number }).version;
    const r = await api.patch(`orders/${o.id}`, { headers: { ...builder, 'If-Match': `"${v}"` }, data: { addressId: addr.id } });
    expect(r.ok()).toBe(true);
  }
  for (const [o, amount, purpose] of [
    [paid.id, '500000', 'FULL'],
    [deposit.id, '200000', 'DEPOSIT'],
  ] as const) {
    const rec = await post<{ transaction: { id: string } }>(`orders/${o}/payments`, { amount, method: 'BANK_TRANSFER', purpose, occurredAt: new Date().toISOString() }, { ...staff, 'Idempotency-Key': randomUUID() });
    await post(`payments/${rec.transaction.id}/verify`, { evidenceRef: 'sao-ke-e2e#1' });
  }
  await post(`livestreams/${ls.id}/end`, {});
  // Wait for the worker: batch → v1 → files → PENDING_APPROVAL.
  let batchId = '';
  await expect
    .poll(
      async () => {
        const b = (await (await api.get(`livestreams/${ls.id}/export-batches`, { headers: builder })).json()) as { items: { id: string; currentVersionId: string | null }[] };
        const current = b.items[0]?.currentVersionId;
        if (!current) return 'no batch';
        batchId = b.items[0]!.id;
        return ((await (await api.get(`export-versions/${current}`, { headers: builder })).json()) as { status: string }).status;
      },
      { timeout: 60_000, intervals: [1000] },
    )
    .toBe('PENDING_APPROVAL');
  live = { id: ls.id, title, batchId };
  // 8.3: a simulated carrier account for the dispatch (a real one is refused until the carrier is SANDBOX_VERIFIED).
  shippingAccountId = (
    await post<{ id: string }>('shipping-accounts', { carrierCode: 'GHN', displayName: `GHN mô phỏng ${sfx}`, simulated: true, pickup: { name: 'Kho E2E', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
  ).id;
  // …and the approval.requested event becomes an in-app notification for the approvers (7.8).
  const db2 = new pg.Client({ connectionString: env('DATABASE_ADMIN_URL') });
  await db2.connect();
  await expect
    .poll(
      async () =>
        (await db2.query("SELECT count(*)::int AS n FROM notifications n JOIN users u ON u.id = n.recipient_user_id WHERE u.email = $1 AND n.kind = 'APPROVAL_REQUIRED' AND n.link = $2", [env('E2E_MANAGER_EMAIL'), `/app/batches/${batchId}`])).rows[0].n as number,
      { timeout: 30_000, intervals: [1000] },
    )
    .toBe(1);
  await db2.end();
});

test.afterAll(async () => {
  worker?.kill();
  await api?.dispose();
});

test('E2E-04 a shop manager reviews the frozen snapshot, downloads File A with its checksum and approves the eligible orders', async ({ page }) => {
  await enrollInBrowser(page, env('E2E_MANAGER_EMAIL'), env('E2E_MANAGER_PASSWORD'));
  // 7.8: the approver is told in-app and follows the notification to the batch.
  await expect(page.getByTestId('unread-count')).toHaveText('1');
  await page.getByTestId('main-nav').getByRole('link', { name: /Thông báo/ }).click();
  const note = page.getByTestId('notification-APPROVAL_REQUIRED');
  await expect(note).toContainText('Có lô đơn cần duyệt');
  await expect(note).toContainText(live.title);
  await expect(note).toContainText('3 đơn đang chờ duyệt');
  await note.getByRole('link', { name: 'Mở' }).click();
  await expect(page).toHaveURL(new RegExp(`/app/batches/${live.batchId}$`));
  await expect(page.getByTestId('unread-count')).toHaveCount(0);
  await expect(page.getByTestId('version-status')).toHaveText('Chờ duyệt');
  await expect(page.getByTestId('simulated-banner')).toHaveText('DỮ LIỆU MÔ PHỎNG — SIMULATED — NOT REAL');

  const table = page.getByTestId('review-table');
  await expect(table.getByRole('row')).toHaveCount(4); // header + 3 orders
  const cods = (await table.getByTestId('cod').allInnerTexts()).map((t) => t.replace(/\s/g, ' ')).sort();
  expect(cods).toEqual(['0 ₫', '300.000 ₫', '500.000 ₫']); // fully paid → 0; deposit → remaining; unpaid → full
  await expect(page.getByTestId('total-cod')).toHaveText(/800\.000/);
  // The order without an address cannot be selected; the API would refuse it anyway (V-6).
  const blocked = table.locator('tr.blocked');
  await expect(blocked).toHaveCount(1);
  await expect(blocked.getByRole('checkbox')).toBeDisabled();
  await expect(blocked).toContainText('ADDRESS_INVALID');

  // File A: the bytes served equal the checksum shown.
  const sha = (await page.getByTestId('sha-SHOP_SUMMARY').innerText()).trim();
  const href = await page.getByTestId('file-SHOP_SUMMARY').getAttribute('href');
  const file = await page.request.get(href!);
  expect(file.status()).toBe(200);
  expect(file.headers()['content-type']).toContain('spreadsheetml');
  expect(file.headers()['x-content-sha256']).toBe(sha);

  await page.getByRole('button', { name: 'Duyệt tất cả đơn hợp lệ' }).click();
  await expect(page.getByTestId('decision-result')).toHaveText('Duyệt một phần');
  await expect(page.getByTestId('version-status')).toHaveText('Duyệt một phần');
  await expect(page.getByTestId('decision-form')).toHaveCount(0);
  const outcomes = (await table.getByTestId('outcome').allInnerTexts()).sort();
  expect(outcomes).toEqual(['Từ chối (NOT_ELIGIBLE: ADDRESS_INVALID)', 'Đã duyệt', 'Đã duyệt']);

  // The inbox lists the batch under "approved".
  await page.getByTestId('main-nav').getByRole('link', { name: 'Duyệt đơn xuất' }).click();
  await page.getByRole('link', { name: 'Đã duyệt' }).click();
  await expect(page.getByTestId('batches-table').getByRole('link', { name: live.title })).toBeVisible();
});

test('E2E-06 (Phase 8 gate) the approved batch is dispatched to the simulated carrier under injected faults: every approved order gets exactly one waybill', async ({ page }) => {
  test.setTimeout(240_000);
  // A 5xx and a lost answer after creation. Since Phase 11 (ADR-016 W-1, R-12, N-3; 11.B.8a/8b) both are possibly
  // accepted: UNKNOWN, never resent at once; the round ends without waiting for them (PARTIALLY_SUBMITTED). The
  // scheduled lookups then find the created order (SUCCEEDED) and a verified ABSENT for the other (FAILED_RETRYABLE),
  // which "retry failed" sends again. Every approved order still gets exactly one waybill, with no duplicate.
  const f = await api.post(`shipping-accounts/${shippingAccountId}/simulator/faults`, { headers: builderAuth, data: { faults: ['HTTP_5XX', 'TIMEOUT_AFTER_CREATE'] } });
  expect(f.ok()).toBe(true);
  await enrollOrLogin(page, env('E2E_MANAGER_EMAIL'), env('E2E_MANAGER_PASSWORD'));
  await page.goto(`/app/batches/${live.batchId}`);
  const panel = page.getByTestId('dispatch-panel');
  await expect(panel.getByLabel('Tài khoản vận chuyển')).toContainText('(mô phỏng)');
  await panel.getByRole('button', { name: 'Gửi đơn sang hãng vận chuyển' }).click();
  const statusAfterReload = async () => {
    await page.reload();
    return page.getByTestId('version-status').innerText();
  };
  await expect.poll(statusAfterReload, { timeout: 90_000, intervals: [3000] }).toBe('Gửi một phần');
  // No scheduler runs in this environment (founder decision 11.B.8b Q4): the job is queued as the scheduler would.
  const jobs = new pg.Client({ connectionString: env('DATABASE_ADMIN_URL') });
  await jobs.connect();
  try {
    const tenantId = (await jobs.query<{ tenant_id: string }>('SELECT tenant_id FROM order_export_batches WHERE id = $1', [live.batchId])).rows[0]!.tenant_id;
    const statuses = async () =>
      (
        await jobs.query<{ status: string }>('SELECT r.status FROM carrier_batch_results r JOIN order_export_batches b ON b.current_version_id = r.version_id WHERE b.id = $1 ORDER BY r.status', [live.batchId])
      ).rows.map((x) => x.status);
    await expect
      .poll(
        async () => {
          await jobs.query("INSERT INTO outbox_events (tenant_id, topic, payload) VALUES ($1, 'carrier.lookups_due', '{}'::jsonb)", [tenantId]);
          return statuses();
        },
        { timeout: 90_000, intervals: [5000] },
      )
      .toEqual(['FAILED_RETRYABLE', 'SUCCEEDED']);
  } finally {
    await jobs.end();
  }
  await page.reload();
  await page.getByTestId('dispatch-panel').getByRole('button', { name: 'Gửi lại đơn lỗi' }).click();
  await expect.poll(statusAfterReload, { timeout: 60_000, intervals: [3000] }).toBe('Đã gửi');
  const waybills = await page.getByTestId('review-table').getByTestId('waybill').allInnerTexts();
  expect(waybills).toHaveLength(2);
  expect(new Set(waybills).size).toBe(2);
  for (const w of waybills) expect(w).toMatch(/^SIMGHN\d{10}$/);
  await expect(page.getByTestId('simulated-banner')).toBeVisible();
  // No duplicate at the "carrier": exactly one simulator order per approved item, despite the faults.
  const db = new pg.Client({ connectionString: env('DATABASE_ADMIN_URL') });
  await db.connect();
  try {
    const r = await db.query(
      `SELECT count(*)::int AS results, count(*) FILTER (WHERE r.status = 'SUCCEEDED')::int AS ok,
              (SELECT count(*)::int FROM carrier_sim_orders o WHERE o.shipping_account_id = $2) AS sim_orders,
              (SELECT count(*)::int FROM carrier_sim_faults x WHERE x.shipping_account_id = $2 AND x.consumed_at IS NULL) AS unused_faults
         FROM carrier_batch_results r JOIN order_export_batches b ON b.current_version_id = r.version_id WHERE b.id = $1`,
      [live.batchId, shippingAccountId],
    );
    expect(r.rows[0]).toEqual({ results: 2, ok: 2, sim_orders: 2, unused_faults: 0 });
  } finally {
    await db.end();
  }
});

test('E2E-05 order staff can open the batch but has no approval controls', async ({ page }) => {
  await page.goto('/login');
  await page.getByLabel('Mã shop').fill(env('E2E_TENANT'));
  await page.getByLabel('Email').fill(env('E2E_STAFF_EMAIL'));
  await page.getByLabel('Mật khẩu').fill(env('E2E_STAFF_PASSWORD'));
  await page.getByRole('button', { name: 'Đăng nhập' }).click();
  await expect(page).toHaveURL(/\/app$/);
  await page.goto(`/app/batches/${live.batchId}`);
  await expect(page.getByTestId('review-table')).toBeVisible();
  await expect(page.getByTestId('decision-form')).toHaveCount(0);
  await expect(page.getByTestId('dispatch-panel')).toHaveCount(0); // no shipments.dispatch
  await expect(page.getByTestId('decision-result')).toHaveText('Duyệt một phần');
});
