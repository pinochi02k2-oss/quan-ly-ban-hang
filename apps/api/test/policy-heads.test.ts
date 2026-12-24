import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { SubmissionGate } from '../src/modules/exports/application/submission-gate';
import { MarkStaleVersions, VersionService } from '../src/modules/exports/application/versions';
import { PolicyReader, PolicyRepository } from '../src/modules/policies/application/policies';
import { POLICY_DEFAULTS, POLICY_KEYS, type PolicyKey } from '../src/modules/policies/domain/policies';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { TransactionRunner, type Tx } from '../src/shared/application/transaction';
import { execute, queryOne } from '../src/shared/infrastructure/db/sql';
import { approvedScenario, pendingScenario, shippingFeeOnEveryOrder } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { holdNext, lockProbe } from './support/locks';
import { createWorld } from './support/world';

/** The buyer pays the shipping fee, also after a deposit: 30,000 more on the COD of the deposit order of the scenario. */
const COLLECTED = { collectFromRecipient: true, appliesTo: 'UNPAID_AND_PARTIAL' };

/**
 * Step 1 of 11.D: the policy heads (ADR-016 §3.2 "Head row", N-1, R-09, 11.D-A5 … A7). Who computes with a policy locks its head
 * first and reads it after that; the approval of a policy locks the same head. The two sides are forced: one stops while it holds
 * its locks, the other must come to wait. The start of a File B, the third reader: file-b-start.test.ts.
 */
describe('policy heads (11.D step 1: CNF-15, 19, 23, 26 to 29)', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** A shop for each test: an approved policy cannot be taken back, and some tests damage their shop. */
  const shop = async () => {
    const { a } = await createWorld(admin, 'heads');
    const owner = (await login(h, a.owner, a.slug)).accessToken;
    const staff = (await login(h, a.staff, a.slug)).accessToken;
    const created = async (path: string, body: object) => {
      const r = await h.http().post(path).set(bearer(owner)).send(body);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return r.body as { id: string };
    };
    const socialAccountId = (await created('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).id;
    const account = (await created('/shipping-accounts', {
      carrierCode: 'GHN',
      displayName: 'GHN mô phỏng',
      simulated: true,
      pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' },
    })) as ShippingAccountRow;
    const actor = { tenantId: a.id, userId: null };
    const approve = (id: string, token = owner) => h.http().post(`/policy-versions/${id}/approve`).set(bearer(token)).then((r) => r); // sent now
    const propose = async (key: PolicyKey, value: object) => (await created(`/policies/${key}/versions`, { value, reason: 'Theo quyết định của chủ shop' })).id;
    return {
      a,
      owner,
      actor,
      propose,
      approve,
      activate: async (key: PolicyKey, value: object) => expect((await approve(await propose(key, value))).status).toBe(200),
      activeVersion: async (key: PolicyKey) => (await admin.query<{ version: number }>("SELECT version FROM automation_policies WHERE tenant_id = $1 AND key = $2 AND status = 'ACTIVE'", [a.id, key])).rows[0]?.version ?? null,
      /** For the scenarios of `support/flows`; every order gets a shipping fee, so a policy decides on the COD. */
      seller: {
        tenantId: a.id,
        owner,
        staff,
        socialAccountId,
        beforeEnd: shippingFeeOnEveryOrder(h, admin, owner),
      },
      hashOf: async (versionId: string) => ((await h.http().get(`/export-versions/${versionId}`).set(bearer(owner))).body as { contentHash: string }).contentHash,
      decide: (versionId: string, contentHashSeen: string) =>
        h.http().post(`/export-versions/${versionId}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_ALL', contentHashSeen }).then((r) => r),
      submit: (approvalItemId: string) => h.app.get(SubmitApprovedItem).execute(actor, { approvalItemId, shippingAccountId: account.id }),
      calls: () => ({ ...(h.app.get(CarrierAdapters).for(account) as SimulatedCarrier).calls }),
      sent: async (approvalItemId: string) => (await admin.query<{ status: string; cod: string }>('SELECT status, cod_sent::text AS cod FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows,
      /** Everything a refused or failed call could have left behind. */
      written: async () =>
        (
          await admin.query<Record<string, unknown>>(
            `SELECT (SELECT string_agg(key || ' ' || version || ' ' || status, ', ' ORDER BY key, version) FROM automation_policies WHERE tenant_id = $1) AS policies,
                    (SELECT string_agg(version_no || ' ' || status, ', ' ORDER BY generated_at, version_no) FROM order_export_versions WHERE tenant_id = $1) AS versions,
                    (SELECT count(*)::int FROM approval_decisions WHERE tenant_id = $1) AS decisions,
                    (SELECT count(*)::int FROM approval_items WHERE tenant_id = $1) AS items,
                    (SELECT count(*)::int FROM carrier_batch_results WHERE tenant_id = $1) AS results,
                    (SELECT count(*)::int FROM outbox_events WHERE tenant_id = $1) AS events,
                    (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1) AS audit`,
            [a.id],
          )
        ).rows[0],
    };
  };

  /** What the flows ask of the policies from now on, in order: the heads they lock, and the version of each policy they read. */
  const watchReader = () => {
    const reader = h.app.get(PolicyReader);
    const locked: PolicyKey[] = [];
    const read: { key: PolicyKey; version: number | null; headLocked: boolean }[] = [];
    const { lock, get } = reader;
    Object.defineProperty(reader, 'lock', {
      configurable: true,
      value: async (tx: Tx, keys: readonly PolicyKey[]) => {
        await lock.call(reader, tx, keys);
        locked.push(...keys);
      },
    });
    Object.defineProperty(reader, 'get', {
      configurable: true,
      value: async (tx: Tx, key: PolicyKey) => {
        const p = await get.call(reader, tx, key);
        read.push({ key, version: p.version, headLocked: locked.includes(key) });
        return p;
      },
    });
    return { locked, read, stop: () => (Reflect.deleteProperty(reader, 'lock'), Reflect.deleteProperty(reader, 'get')) };
  };

  describe('the approval of a policy and a decision', () => {
    // The same content again: only the version number tells which one was read.
    const KEYS = (['approval', 'payment_rules', 'shipping_fee'] as const).map((key) => ({ key, value: POLICY_DEFAULTS[key] }));

    it.each(KEYS)('CNF-19 / CNF-27 $key: the approval waits for a decision that has read the policy', async ({ key, value }) => {
      const x = await shop();
      await x.activate(key, value);
      const s = await pendingScenario(h, admin, x.seller);
      const [next, hash] = [await x.propose(key, value), await x.hashOf(s.versionId)];
      const { waitsFor } = lockProbe(admin);
      const held = holdNext(h.app.get(VersionService), 'liveHash'); // the policies are read and the money is compared; nothing is written yet
      const deciding = x.decide(s.versionId, hash);
      let approving!: ReturnType<typeof x.approve>;
      try {
        const decision = await held.pid;
        approving = x.approve(next);
        await waitsFor(decision);
        expect(await x.activeVersion(key)).toBe(1);
      } finally {
        held.release();
      }
      expect([(await deciding).status, (await approving).status]).toEqual([201, 200]);
      expect(await x.activeVersion(key)).toBe(2);
    });

    it.each(KEYS)('CNF-19 / CNF-27 $key: a decision that comes during the approval waits before it reads its first policy, and then reads the new version, never the default', async ({ key, value }) => {
      const x = await shop();
      await x.activate(key, value);
      const s = await pendingScenario(h, admin, x.seller);
      const [next, hash] = [await x.propose(key, value), await x.hashOf(s.versionId)];
      const { waitsFor } = lockProbe(admin);
      const held = holdNext(h.app.get(PolicyRepository), 'activate'); // the old version is SUPERSEDED and the new one ACTIVE, not committed
      const watch = watchReader();
      const approving = x.approve(next);
      let deciding!: ReturnType<typeof x.decide>;
      try {
        const activation = await held.pid;
        deciding = x.decide(s.versionId, hash);
        await waitsFor(activation);
        expect(watch.read).toEqual([]);
      } finally {
        held.release();
        await Promise.allSettled([approving, deciding]);
        watch.stop();
      }
      const [approved, decided] = [await approving, await deciding];
      expect([approved.status, decided.status], JSON.stringify(decided.body)).toEqual([200, 201]);
      expect(watch.read.filter((r) => r.key === key).map((r) => r.version)).toEqual([2]);
    });

    it('CNF-15 a policy that changes a COD is approved while a decision runs: it waits, then the version goes STALE and nothing is sent with the old COD', async () => {
      const x = await shop();
      const s = await pendingScenario(h, admin, x.seller);
      const [next, hash] = [await x.propose('shipping_fee', COLLECTED), await x.hashOf(s.versionId)];
      const { waitsFor } = lockProbe(admin);
      const held = holdNext(h.app.get(VersionService), 'liveHash');
      const deciding = x.decide(s.versionId, hash);
      let approving!: ReturnType<typeof x.approve>;
      try {
        const decision = await held.pid;
        approving = x.approve(next);
        await waitsFor(decision);
      } finally {
        held.release();
      }
      const decided = await deciding;
      expect([decided.status, (await approving).status]).toEqual([201, 200]);
      // What the worker does with the event of the approval.
      expect(await h.app.get(MarkStaleVersions).execute(x.actor, { all: true }, 'policy activated')).toEqual({ stale: 1, regenerated: 1 });
      expect((await x.written())!.versions).toBe('1 SUPERSEDED, 2 GENERATED');
      expect((await admin.query<{ s: string }>('SELECT to_status AS s FROM order_export_version_events WHERE version_id = $1 ORDER BY created_at, id', [s.versionId])).rows.map((e) => e.s)).toContain('STALE');
      const before = x.calls();
      const items = (decided.body as { items: { id: string; outcome: string }[] }).items.filter((i) => i.outcome === 'APPROVED');
      expect(items.length).toBeGreaterThan(0);
      for (const i of items) expect(await x.submit(i.id)).toEqual({ outcome: 'REFUSED', reason: 'APPROVAL_INVALIDATED' });
      expect(x.calls()).toEqual(before);
    });

    it('CNF-15 a decision that comes while such a policy is being approved waits, sees the new COD and is refused: STALE_VERSION, nothing decided', async () => {
      const x = await shop();
      const s = await pendingScenario(h, admin, x.seller);
      const [next, hash] = [await x.propose('shipping_fee', COLLECTED), await x.hashOf(s.versionId)];
      const { waitsFor } = lockProbe(admin);
      const held = holdNext(h.app.get(PolicyRepository), 'activate');
      const approving = x.approve(next);
      let deciding!: ReturnType<typeof x.decide>;
      try {
        const activation = await held.pid;
        deciding = x.decide(s.versionId, hash);
        await waitsFor(activation);
      } finally {
        held.release();
      }
      const [approved, decided] = [await approving, await deciding];
      expect(approved.status).toBe(200);
      expect([decided.status, decided.body.code, decided.body.meta]).toEqual([409, 'STALE_VERSION', { reason: 'LIVE_DATA_CHANGED' }]);
      expect(await x.written()).toMatchObject({ decisions: 0, versions: '1 PENDING_APPROVAL' });
    });
  });

  describe('the approval of a policy and a submission', () => {
    it.each([
      { key: 'payment_rules', value: POLICY_DEFAULTS.payment_rules },
      { key: 'shipping_fee', value: COLLECTED },
    ] as const)('CNF-27 $key: the approval waits until the submission is recorded; it is sent with the COD that was approved', async ({ key, value }) => {
      const x = await shop();
      const s = await approvedScenario(h, admin, x.seller);
      const next = await x.propose(key, value);
      const { waitsFor } = lockProbe(admin);
      const held = holdNext(h.app.get(SubmissionGate), 'stillFresh'); // compared with the live money; the request is not recorded yet
      const submitting = x.submit(s.deposit.id);
      let approving!: ReturnType<typeof x.approve>;
      try {
        const submission = await held.pid;
        approving = x.approve(next);
        await waitsFor(submission);
        expect(await x.activeVersion(key)).toBeNull();
      } finally {
        held.release();
      }
      expect(await submitting).toMatchObject({ outcome: 'SUCCEEDED' });
      expect((await approving).status).toBe(200);
      expect(await x.sent(s.deposit.id)).toEqual([{ status: 'SUCCEEDED', cod: '300000' }]);
    });

    it('CNF-15 / CNF-27 a submission that comes while a policy is being approved waits, sees the new COD and sends nothing: STALE_ITEM', async () => {
      const x = await shop();
      const s = await approvedScenario(h, admin, x.seller);
      const next = await x.propose('shipping_fee', COLLECTED);
      const before = x.calls();
      const { waitsFor } = lockProbe(admin);
      const held = holdNext(h.app.get(PolicyRepository), 'activate');
      const approving = x.approve(next);
      let submitting!: ReturnType<typeof x.submit>;
      try {
        const activation = await held.pid;
        submitting = x.submit(s.deposit.id);
        await waitsFor(activation);
      } finally {
        held.release();
      }
      expect((await approving).status).toBe(200);
      expect(await submitting).toEqual({ outcome: 'REFUSED', reason: 'STALE_ITEM' });
      expect([x.calls(), await x.sent(s.deposit.id)]).toEqual([before, []]);
    });
  });

  it('CNF-27 a decision and a submission lock the head of every policy they read, before they read it', async () => {
    const x = await shop();
    const s = await pendingScenario(h, admin, x.seller);
    const hash = await x.hashOf(s.versionId);
    const watch = watchReader();
    try {
      const decided = await x.decide(s.versionId, hash);
      expect(decided.status, JSON.stringify(decided.body)).toBe(201);
      expect([...new Set(watch.read.map((r) => r.key))].sort()).toEqual(['approval', 'payment_rules', 'shipping_fee']);
      expect(watch.read.filter((r) => !r.headLocked)).toEqual([]);
      const item = (decided.body as { items: { id: string; orderId: string }[] }).items.find((i) => i.orderId === s.orders.deposit)!;
      watch.locked.length = watch.read.length = 0;
      expect(await x.submit(item.id)).toMatchObject({ outcome: 'SUCCEEDED' });
      expect([...new Set(watch.read.map((r) => r.key))].sort()).toEqual(['payment_rules', 'shipping_fee']);
      expect(watch.read.filter((r) => !r.headLocked)).toEqual([]);
    } finally {
      watch.stop();
    }
  });

  it('CNF-23 while versions of a policy are approved one after the other, a reader never gets the default of a key that was approved once; the default is for a key never approved', async () => {
    const x = await shop();
    await x.activate('shipping_fee', COLLECTED);
    const reader = h.app.get(PolicyReader);
    const read = (key: PolicyKey, locking: boolean) =>
      h.app.get(TransactionRunner).inTenant(x.actor, async (t) => {
        if (locking) await reader.lock(t, [key]);
        return (await reader.get(t, key)).version;
      });
    let done = false;
    const seen = await Promise.all([
      ...[false, true].map(async (locking) => {
        const versions: (number | null)[] = [];
        while (!done) versions.push(await read('shipping_fee', locking));
        return versions;
      }),
      (async () => {
        for (let n = 0; n < 10; n++) await x.activate('shipping_fee', COLLECTED);
        done = true;
        return [];
      })(),
    ]);
    for (const versions of seen.slice(0, 2)) {
      expect(versions.length).toBeGreaterThan(20);
      expect(versions).not.toContain(null);
      expect(versions).toEqual([...versions].sort((p, q) => p! - q!)); // never back to an older one either
    }
    expect(await read('shipping_fee', true)).toBe(11);
    expect(await read('payment_rules', true)).toBeNull();
  });

  it('CNF-26 every shop has the head of every policy, a new shop and a policy never approved too; the application can neither add, remove nor change one', async () => {
    const x = await shop();
    const heads = await admin.query<{ keys: string[] }>('SELECT array_agg(key ORDER BY key) AS keys FROM tenants t LEFT JOIN policy_heads h ON h.tenant_id = t.id GROUP BY t.id');
    expect(heads.rows.length).toBeGreaterThanOrEqual(2);
    for (const r of heads.rows) expect(r.keys).toEqual([...POLICY_KEYS].sort());
    const asApp = (sql: string, params: unknown[] = []) => h.app.get(TransactionRunner).inTenant(x.actor, (t) => execute(t, sql, params));
    expect(await asApp('SELECT 1 FROM policy_heads')).toBe(POLICY_KEYS.length); // of its own shop only
    await expect(asApp("INSERT INTO policy_heads (tenant_id, key) VALUES ($1, 'ai')", [x.a.id])).rejects.toMatchObject({ code: '42501' });
    await expect(asApp("DELETE FROM policy_heads WHERE key = 'ai'")).rejects.toMatchObject({ code: '42501' });
    await expect(asApp("UPDATE policy_heads SET key = 'ai' WHERE key = 'ai'")).rejects.toMatchObject({ code: '42501' });
    await expect(asApp("UPDATE policy_heads SET lock_only = 'x' WHERE key = 'ai'")).rejects.toMatchObject({ code: '23514' });
  });

  it('N-1 nothing is computed without the lock: a decision, a submission and an approval of a policy fail in a shop without the head, and write nothing', async () => {
    const x = await shop();
    const s = await approvedScenario(h, admin, x.seller);
    const t = await pendingScenario(h, admin, x.seller);
    const [next, hash] = [await x.propose('shipping_fee', COLLECTED), await x.hashOf(t.versionId)];
    await admin.query("DELETE FROM policy_heads WHERE tenant_id = $1 AND key = 'shipping_fee'", [x.a.id]);
    const before = [await x.written(), x.calls()];
    expect((await x.decide(t.versionId, hash)).status).toBe(500);
    await expect(x.submit(s.deposit.id)).rejects.toThrow(/no head/);
    expect((await x.approve(next)).status).toBe(500);
    expect([await x.written(), x.calls()]).toEqual(before);
  });

  it('CNF-23 / CNF-28 an approved history without an active version: a decision and a submission fail and write nothing, the default is not used; a newly approved version repairs it', async () => {
    const x = await shop();
    await x.activate('shipping_fee', POLICY_DEFAULTS.shipping_fee);
    const s = await approvedScenario(h, admin, x.seller);
    const t = await pendingScenario(h, admin, x.seller);
    const hash = await x.hashOf(t.versionId);
    // Only by hand: an approval replaces the active version in one transaction.
    await admin.query("UPDATE automation_policies SET status = 'SUPERSEDED' WHERE tenant_id = $1 AND key = 'shipping_fee'", [x.a.id]);
    const before = [await x.written(), x.calls()];
    expect((await x.decide(t.versionId, hash)).status).toBe(500);
    await expect(x.submit(s.deposit.id)).rejects.toThrow(/shipping_fee was approved before \(v1\) but has no active version/);
    expect([await x.written(), x.calls()]).toEqual(before);
    await x.activate('shipping_fee', POLICY_DEFAULTS.shipping_fee);
    expect((await x.decide(t.versionId, hash)).status).toBe(201);
    expect(await x.submit(s.deposit.id)).toMatchObject({ outcome: 'SUCCEEDED' });
  });

  it('CNF-29 the approval of a policy never waits without a limit: with readers that keep arriving it ends after 3 s with POLICY_BUSY and changes nothing; the same call then goes through', async () => {
    const x = await shop();
    const next = await x.propose('shipping_fee', COLLECTED);
    const before = await x.written();
    let stop = false;
    let arrived = 0;
    // Two readers take turns, so that at every moment one of them holds the head. Each single wait is short: only a limit on the whole statement ends this.
    const reader = async (firstAfterMs: number) => {
      const c = await admin.connect();
      try {
        await c.query('SELECT pg_sleep($1)', [firstAfterMs / 1000]);
        while (!stop) {
          await c.query('BEGIN');
          await c.query("SELECT 1 FROM policy_heads WHERE tenant_id = $1 AND key = 'shipping_fee' FOR SHARE", [x.a.id]);
          arrived++;
          await c.query('SELECT pg_sleep(0.3)');
          await c.query('COMMIT');
        }
      } finally {
        c.release();
      }
    };
    const readers = Promise.all([reader(0), reader(150)]);
    try {
      await expect.poll(() => arrived, { interval: 10 }).toBeGreaterThanOrEqual(2);
      const [from, first] = [performance.now(), arrived];
      const r = await x.approve(next);
      const took = performance.now() - from;
      expect([r.status, r.body.code, r.body.meta]).toEqual([409, 'POLICY_BUSY', { key: 'shipping_fee' }]);
      expect(took).toBeGreaterThan(2_900);
      expect(took).toBeLessThan(5_000);
      expect(arrived - first).toBeGreaterThan(3); // they were let through while the approval waited
      expect(await x.written()).toEqual(before);
    } finally {
      stop = true;
      await readers;
    }
    expect((await x.approve(next)).status).toBe(200);
    expect(await x.activeVersion('shipping_fee')).toBe(1);
  });

  it('CNF-29 the limit is for the lock alone: after it the transaction has the limit it had before', async () => {
    const x = await shop();
    const limits = await h.app.get(TransactionRunner).inTenant(x.actor, async (t) => {
      const limit = async () => (await queryOne(t, z.object({ v: z.string() }), "SELECT current_setting('statement_timeout') AS v"))!.v;
      const out: string[] = [];
      for (const before of ['0', '7s']) {
        await execute(t, "SELECT set_config('statement_timeout', $1, true)", [before]);
        await h.app.get(PolicyRepository).lockHeadForApproval(t, 'ai');
        out.push(await limit());
      }
      return out;
    });
    expect(limits).toEqual(['0', '7s']);
  });

  it('who may not approve a policy does not wait for it either: 403 at once; a rejection needs no head', async () => {
    const x = await shop();
    const shopAdmin = (await login(h, x.a.admin, x.a.slug)).accessToken;
    const next = await x.propose('shipping_fee', COLLECTED);
    await lockProbe(admin).holding("SELECT 1 FROM policy_heads WHERE key = 'shipping_fee' AND tenant_id", x.a.id, async () => {
      const r = await x.approve(next, shopAdmin);
      expect([r.status, r.body.code]).toEqual([403, 'SHOP_OWNER_REQUIRED']);
      expect((await h.http().post(`/policy-versions/${next}/reject`).set(bearer(x.owner))).status).toBe(200);
    });
  });
});
