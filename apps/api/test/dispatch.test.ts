import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MAX_TRIES, ProcessDispatchItem, RetryLaterError } from '../src/modules/shipping/application/dispatch';
import { RunDueLookups } from '../src/modules/shipping/application/lookups';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/** 8.3: dispatching a version item by item, settling it, and retrying failed items only (FR-SHP-2, APR-06). */
describe('dispatch of an approved version and retry of failed items only (8.3)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'dsp');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHTK', displayName: 'GHTK mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const scenario = () => approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  const sim = () => h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
  const dispatch = (versionId: string, token = owner, key = randomUUID()) => h.http().post(`/export-versions/${versionId}/dispatch`).set(bearer(token)).set('Idempotency-Key', key).send({ shippingAccountId: account.id });
  const retry = (versionId: string) => h.http().post(`/export-versions/${versionId}/dispatch/retry-failed`).set(bearer(owner)).set('Idempotency-Key', randomUUID());
  const status = async (versionId: string) => ((await h.http().get(`/export-versions/${versionId}`).set(bearer(owner))).body as { status: string }).status;
  const faults = (list: string[]) => h.http().post(`/shipping-accounts/${account.id}/simulator/faults`).set(bearer(owner)).send({ faults: list });
  /** What the worker does: each queued item, retried while it throws RetryLaterError (the outbox backoff, without the wait). */
  const drain = async (dispatchId: string) => {
    const events = (await admin.query<{ payload: { dispatchItemId: string } }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.submit_item' AND payload->>'dispatchId' = $2 ORDER BY created_at, id", [world.a.id, dispatchId])).rows;
    const outcomes: string[] = [];
    for (const e of events) {
      for (let attempt = 1; attempt <= MAX_TRIES + 1; attempt++) {
        try {
          outcomes.push((await h.app.get(ProcessDispatchItem).execute(world.a.id, e.payload.dispatchItemId)).outcome);
          break;
        } catch (err) {
          if (!(err instanceof RetryLaterError)) throw err;
        }
      }
    }
    return outcomes;
  };

  it('FR-SHP-2 dispatch queues one job per approved item; the round ends SUBMITTED with one waybill each; only shipments.dispatch may start it', async () => {
    const s = await scenario();
    expect((await dispatch(s.versionId, staff)).status).toBe(403);
    const key = randomUUID();
    const r = await dispatch(s.versionId, owner, key);
    expect(r.status, JSON.stringify(r.body)).toBe(202);
    expect(r.body).toMatchObject({ versionId: s.versionId, kind: 'INITIAL', itemCount: 2 }); // the rejected unpaid order is not dispatched
    expect((await dispatch(s.versionId, owner, key)).body.dispatchId).toBe(r.body.dispatchId); // idempotent replay
    expect(await status(s.versionId)).toBe('SUBMITTING');
    expect((await dispatch(s.versionId)).body.code).toBe('VERSION_NOT_DISPATCHABLE'); // one round at a time
    expect((await drain(r.body.dispatchId as string)).sort()).toEqual(['SUCCEEDED', 'SUCCEEDED']);
    expect(await status(s.versionId)).toBe('SUBMITTED');
    const view = (await h.http().get(`/export-versions/${s.versionId}/submissions`).set(bearer(staff))).body as { dispatches: { completedAt: string | null; succeededCount: number }[]; results: { status: string; waybill: string; codSent: string }[] };
    expect(view.dispatches).toHaveLength(1);
    expect(view.dispatches[0]).toMatchObject({ succeededCount: 2 });
    expect(view.results.map((x) => [x.status, x.codSent]).sort()).toEqual([
      ['SUCCEEDED', '0'],
      ['SUCCEEDED', '300000'],
    ]);
    expect(new Set(view.results.map((x) => x.waybill)).size).toBe(2);
    const events = (await h.http().get(`/export-versions/${s.versionId}`).set(bearer(owner))).body.events.map((e: { toStatus: string }) => e.toStatus);
    expect(events.slice(-2)).toEqual(['SUBMITTING', 'SUBMITTED']);
  });

  it('IDEM-08 one Idempotency-Key for two versions: the second dispatch is a conflict and starts nothing; the first still replays', async () => {
    const [a, b, key] = [await scenario(), await scenario(), randomUUID()];
    const rounds = async (versionId: string) => (await admin.query('SELECT 1 FROM carrier_dispatches WHERE version_id = $1', [versionId])).rowCount;
    const first = await dispatch(a.versionId, owner, key);
    expect(first.status, JSON.stringify(first.body)).toBe(202);
    const untouched = await status(b.versionId);
    const other = await dispatch(b.versionId, owner, key);
    expect([other.status, other.body.code, other.headers['idempotent-replayed']]).toEqual([409, 'IDEMPOTENCY_CONFLICT', undefined]);
    expect([await rounds(a.versionId), await rounds(b.versionId), await status(b.versionId)]).toEqual([1, 0, untouched]);
    const replay = await dispatch(a.versionId, owner, key);
    expect([replay.headers['idempotent-replayed'], replay.body.dispatchId]).toEqual(['true', first.body.dispatchId]);
    const second = await dispatch(b.versionId);
    expect(second.status, JSON.stringify(second.body)).toBe(202);
    for (const r of [first, second]) await drain(r.body.dispatchId as string);
  });

  it('APR-06 a failing item ends the round PARTIALLY_SUBMITTED; retry-failed resubmits only that item; the succeeded one is never called again', async () => {
    const s = await scenario();
    // Since 11.B.8a (W-1, R-12) a 5xx is possibly accepted: the item is UNKNOWN and only looked up. Since 11.B.8b the
    // round does not wait for it (NR-4) and "retry failed" does not pick it (Q2): the scheduled lookup does. It finds a
    // verified ABSENT, so the item becomes FAILED_RETRYABLE, and "retry failed" then sends it again.
    await faults(['HTTP_5XX']);
    const r = await dispatch(s.versionId);
    const outcomes = await drain(r.body.dispatchId as string);
    expect(outcomes.sort()).toEqual(['SUCCEEDED', 'UNKNOWN_NEEDS_RECONCILIATION']);
    expect(await status(s.versionId)).toBe('PARTIALLY_SUBMITTED');
    expect((await retry(s.versionId)).body.code).toBe('NOTHING_TO_DISPATCH'); // the unknown item is not resent
    h.clock.advance(31_000);
    expect(await h.app.get(RunDueLookups).execute({ tenantId: world.a.id, userId: null })).toMatchObject({ claimed: 1, outcomes: { FAILED_RETRYABLE: 1 } });
    const before = { ...sim().calls };
    const again = await retry(s.versionId);
    expect(again.status, JSON.stringify(again.body)).toBe(202);
    expect(again.body).toMatchObject({ kind: 'RETRY_FAILED', itemCount: 1 });
    expect(await drain(again.body.dispatchId as string)).toEqual(['SUCCEEDED']);
    expect(sim().calls.create - before.create).toBe(1); // only the failed item reached the carrier
    expect(await status(s.versionId)).toBe('SUBMITTED');
    expect((await retry(s.versionId)).body.code).toBe('VERSION_NOT_DISPATCHABLE');
    const counts = (await admin.query("SELECT count(*)::int AS n, count(*) FILTER (WHERE status = 'SUCCEEDED')::int AS ok FROM carrier_batch_results WHERE version_id = $1", [s.versionId])).rows[0];
    expect(counts).toEqual({ n: 2, ok: 2 });
  });

  it('APR-06 a final rejection is not retried: nothing to dispatch, the version stays PARTIALLY_SUBMITTED', async () => {
    const s = await scenario();
    await faults(['REJECT']);
    const r = await dispatch(s.versionId);
    expect((await drain(r.body.dispatchId as string)).sort()).toEqual(['FAILED_FINAL', 'SUCCEEDED']);
    expect(await status(s.versionId)).toBe('PARTIALLY_SUBMITTED');
    const again = await retry(s.versionId);
    expect([again.status, again.body.code]).toEqual([409, 'NOTHING_TO_DISPATCH']);
    expect(await status(s.versionId)).toBe('PARTIALLY_SUBMITTED');
  });

  it('a version that is not approved, or whose approval was invalidated, cannot be dispatched', async () => {
    const s = await scenario();
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT');
    const { MarkStaleVersions } = await import('../src/modules/exports/application/versions');
    await h.app.get(MarkStaleVersions).execute({ tenantId: world.a.id, userId: null }, { orderId: s.orders.deposit }, 'payment verified');
    const r = await dispatch(s.versionId);
    expect([r.status, r.body.code]).toEqual([409, 'VERSION_NOT_CURRENT']);
    expect((await h.http().get(`/export-versions/${randomUUID()}/submissions`).set(bearer(owner))).status).toBe(404);
  });
});
