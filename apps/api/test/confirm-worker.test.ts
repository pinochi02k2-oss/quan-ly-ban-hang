import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { MarkStaleVersions } from '../src/modules/exports/application/versions';
import { InlineDispatcher, OutboxRelay } from '../src/modules/outbox/infrastructure/outbox-relay';
import { Db } from '../src/shared/infrastructure/db/db';
import { buildHandlers } from '../src/worker-handlers';
import { insertCarrierRow, LIVE_ROWS } from './support/carrier-rows';
import { approvedScenario, shippingFeeOnEveryOrder } from './support/flows';
import { bearer, createHarness, login, type Harness } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { captureJobLogs } from './support/worker-logs';
import { createWorld, type World } from './support/world';

/**
 * Step 4 of 11.D through the worker: its own table of handlers takes the events that the application has stored. The database is this
 * file's own, because the relay takes the events of every shop.
 */
describe('approved orders and the worker (11.D step 4: CNF-01, CNF-20)', { timeout: 120_000 }, () => {
  let isolated: IsolatedDatabase | undefined;
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let drain: () => Promise<void>;
  let shop: Parameters<typeof approvedScenario>[2];
  let accountId: string;
  const post = (path: string, body: object = {}) => h.http().post(path).set(bearer(shop.owner)).set('Idempotency-Key', randomUUID()).send(body).then((r) => r);

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('confirm');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 4 });
    world = await createWorld(admin, 'cw');
    h = await createHarness({ databaseUrl: isolated.appUrl });
    const [owner, staff] = [(await login(h, world.a.owner, world.a.slug)).accessToken, (await login(h, world.a.staff, world.a.slug)).accessToken];
    shop = { tenantId: world.a.id, owner, staff, socialAccountId: '', beforeEnd: shippingFeeOnEveryOrder(h, admin, owner) };
    shop.socialAccountId = (await post('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body.id as string;
    accountId = (await post('/shipping-accounts', { carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })).body.id as string;
    const logs = await captureJobLogs();
    const db = h.app.get(Db);
    const relay = new OutboxRelay(db, new InlineDispatcher(db, buildHandlers(h.app), { maxAttempts: 1, backoffSeconds: 0 }, logs.log), { log: logs.log });
    drain = async () => {
      while ((await relay.runOnce()).claimed > 0);
      expect(logs.lines().filter((l) => l.event !== 'job.completed')).toEqual([]);
    };
  }, 120_000);
  afterAll(async () => {
    await h?.close();
    await admin?.end();
    await isolated?.drop();
  });

  const version = async (id: string) => (await admin.query<{ status: string }>('SELECT status FROM order_export_versions WHERE id = $1', [id])).rows[0]!.status;

  it('CNF-01 the worker takes the confirmations of an approval, and starts no check of the versions for them: the approval stands', async () => {
    const s = await approvedScenario(h, admin, shop);
    const checks = vi.spyOn(h.app.get(MarkStaleVersions), 'execute');
    try {
      await drain();
      const causes = checks.mock.calls.map(([, , cause]) => cause);
      expect(causes).toContain('order changed'); // from the livestream, before the version was made
      expect(causes).not.toContain('order confirmed');
    } finally {
      checks.mockRestore();
    }
    expect((await admin.query("SELECT payload->>'source' AS source, status, last_error AS error FROM outbox_events WHERE topic = 'order.confirmed'")).rows).toEqual(Array(2).fill({ source: 'approval', status: 'done', error: null }));
    expect(await version(s.versionId)).toBe('PARTIALLY_APPROVED');
  });

  it('CNF-20 a new shipping fee policy is approved: every order with a live carrier row gets one exception, whatever the status of the row', async () => {
    for (const row of LIVE_ROWS) {
      const s = await approvedScenario(h, admin, shop);
      await insertCarrierRow(admin, { versionId: s.versionId, approvalItemId: s.deposit.id, staffId: world.a.staff.id, accountId }, row.status, row.held);
    }
    const exceptions = async () =>
      (
        await admin.query<{ status: string; kind: string; sent: string; live: string }>(
          `SELECT r.status, x.kind, x.detail->>'carrierCodSent' AS sent, x.detail->>'liveFinalCod' AS live
             FROM carrier_result_exceptions x JOIN carrier_batch_results r ON r.id = x.result_id WHERE x.tenant_id = $2 ORDER BY array_position($1::text[], r.status), x.created_at`,
          [LIVE_ROWS.map((r) => r.status), world.a.id],
        )
      ).rows;
    await drain();
    expect(await exceptions()).toEqual([]);

    // The buyer pays the shipping fee at the door from now on: the COD of the deposit orders goes from 300,000 to 330,000.
    const proposed = await post('/policies/shipping_fee/versions', { value: { collectFromRecipient: true, appliesTo: 'UNPAID_AND_PARTIAL' }, reason: 'Theo quyết định của chủ shop' });
    expect((await post(`/policy-versions/${proposed.body.id}/approve`)).status).toBe(200);
    await drain();
    expect(await exceptions()).toEqual(LIVE_ROWS.map(({ status }) => ({ status, kind: 'POST_SUBMISSION_FINANCIAL_CHANGE', sent: '300000', live: '330000' })));
  });
});
