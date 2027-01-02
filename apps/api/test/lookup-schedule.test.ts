import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { Logger } from '@nestjs/common';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { ProcessDispatchItem } from '../src/modules/shipping/application/dispatch';
import { RunDueLookups } from '../src/modules/shipping/application/lookups';
import { CarrierAdapters, CarrierResultRepository, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { LOOKUP_LEASE_MS, LOOKUP_THRESHOLD_MS, nextLookupAt, thresholdReached, undecidedThresholdReached } from '../src/modules/shipping/domain/lookup-schedule';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { TransactionRunner } from '../src/shared/application/transaction';
import { approvedScenario as scenarioFlow } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { holdNext, lockProbe } from './support/locks';
import { createWorld, type World } from './support/world';

const S = 1000;
const M = 60 * S;
const H = 60 * M;

/**
 * Phase 11 step 11.B.8b (ADR-016 §3.3 "Lookup schedule": N-3 provisional, NR-1, NR-2, NR-4, OD-1, OD-2, OD-5; founder
 * decisions 11.B.8b Q1–Q6; migration 0049). ONE-52, ONE-64, ONE-65 (database and use case), OD-5.
 */
describe('the lookup schedule of UNKNOWN rows (pure rules)', () => {
  const u = new Date('2026-12-11T00:00:00Z');
  const at = (ms: number) => new Date(u.getTime() + ms);

  it('N-3 slots from uncertain_at: 30 s, 2 min, 10 min, 30 min, 1 h, then hourly; NR-1 one catch-up, then the next future slot', () => {
    const next = (nowMs: number) => nextLookupAt({ uncertainAt: u, lastSentAt: null, lookupsSinceSend: 3, now: at(nowMs) }).getTime() - u.getTime();
    expect([0, 30 * S, 2 * M, 10 * M, 30 * M, H, 2 * H].map(next)).toEqual([30 * S, 2 * M, 10 * M, 30 * M, H, 2 * H, 3 * H]);
    expect(next(5 * H + 7 * M)).toBe(6 * H); // missed slots are not replayed one by one
  });

  it('OD-2 the first lookup of a new send is 30 s after it, or at once if that time has passed', () => {
    expect(nextLookupAt({ uncertainAt: u, lastSentAt: at(3 * H), lookupsSinceSend: 0, now: at(3 * H + 5 * S) })).toEqual(at(3 * H + 30 * S));
    expect(nextLookupAt({ uncertainAt: u, lastSentAt: at(3 * H), lookupsSinceSend: 0, now: at(4 * H) })).toEqual(at(4 * H));
  });

  it('NR-2 / OD-1 the 24-hour threshold counts from uncertain_at and needs a second lookup of the latest send', () => {
    expect(thresholdReached({ uncertainAt: u, lookupsSinceSend: 9, now: at(LOOKUP_THRESHOLD_MS - 1) })).toBe(false);
    expect(thresholdReached({ uncertainAt: u, lookupsSinceSend: 1, now: at(LOOKUP_THRESHOLD_MS + H) })).toBe(false); // first lookup of this send
    expect(thresholdReached({ uncertainAt: u, lookupsSinceSend: 2, now: at(LOOKUP_THRESHOLD_MS + H) })).toBe(true);
  });

  it('13.F: an attempt that could not look the row up at all moves it past the 24 hours only if an earlier attempt could not decide either', () => {
    const reached = (ms: number, lookupsSinceSend: number, attemptedBefore: boolean) => undecidedThresholdReached({ uncertainAt: u, lookupsSinceSend, attemptedBefore, now: at(ms) });
    expect(reached(LOOKUP_THRESHOLD_MS - 1, 9, true)).toBe(false);
    expect(reached(LOOKUP_THRESHOLD_MS, 0, false)).toBe(false); // the first attempt after a long interruption: one more slot
    expect(reached(LOOKUP_THRESHOLD_MS, 0, true)).toBe(true);
    expect(reached(LOOKUP_THRESHOLD_MS, 1, false)).toBe(true); // it was looked up before the account went away
  });
});

describe('RunDueLookups (11.B.8b)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'lks');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const actor = { tenantId: '', userId: null };
  const scenario = () => scenarioFlow(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  const sim = () => h.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
  const calls = () => ({ ...sim().calls });
  const faults = (list: string[]) => h.http().post(`/shipping-accounts/${account.id}/simulator/faults`).set(bearer(owner)).send({ faults: list });
  const submit = (approvalItemId: string) => h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId, shippingAccountId: account.id });
  const run = () => h.app.get(RunDueLookups).execute({ ...actor, tenantId: world.a.id });
  const row = async (approvalItemId: string) =>
    (await admin.query('SELECT id, status, last_error_code, uncertain_at, last_sent_at, lookups_since_send, next_lookup_at, lookup_lease_until FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows[0];
  /** Leaves every other UNKNOWN row of the shop out of this test's runs (they are not due before the far future). */
  const isolate = (keep: string) => admin.query("UPDATE carrier_batch_results SET next_lookup_at = now() + interval '100 years' WHERE tenant_id = $1 AND status = 'UNKNOWN_NEEDS_RECONCILIATION' AND id <> $2", [world.a.id, keep]);

  it('ONE-52 / OD-2 a lost answer is scheduled 30 s after its send; nothing is due before; a failed lookup keeps UNKNOWN with the next slot; the job never sends', async () => {
    const s = await scenario();
    await faults(['TIMEOUT_BEFORE_CREATE', 'LOOKUP_UNAVAILABLE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const r0 = await row(s.paid.id);
    await isolate(r0.id);
    expect(r0.next_lookup_at.getTime() - r0.last_sent_at.getTime()).toBe(30 * S);
    expect(r0.uncertain_at).toEqual(r0.last_sent_at);
    const c0 = calls();
    h.clock.advance(10 * S);
    expect(await run()).toMatchObject({ claimed: 0 });
    h.clock.advance(21 * S);
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { UNKNOWN_NEEDS_RECONCILIATION: 1 } });
    const r1 = await row(s.paid.id);
    expect(r1).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', last_error_code: 'LOOKUP_UNAVAILABLE', lookups_since_send: 1, lookup_lease_until: null });
    expect(r1.next_lookup_at.getTime() - r1.uncertain_at.getTime()).toBe(2 * M);
    expect([calls().create - c0.create, calls().lookup - c0.lookup]).toEqual([0, 1]);
    // ONE-52: the next lookup answers ABSENT (verified, the simulator's E-4): FAILED_RETRYABLE; still no send by the job.
    h.clock.advance(2 * M);
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { FAILED_RETRYABLE: 1 } });
    expect(calls().create).toBe(c0.create);
    expect((await row(s.paid.id)).next_lookup_at).toBeNull();
  });

  it('NR-2 / OD-1 past 24 hours the first lookup of the latest send keeps UNKNOWN for one more slot; the next failed lookup ends in MANUAL_RECONCILIATION', async () => {
    const s = await scenario();
    await faults(['TIMEOUT_BEFORE_CREATE', 'LOOKUP_UNAVAILABLE', 'LOOKUP_UNAVAILABLE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    await isolate((await row(s.paid.id)).id);
    h.clock.advance(25 * H); // the job did not run for a day (NR-1: one catch-up lookup, not twenty-five)
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { UNKNOWN_NEEDS_RECONCILIATION: 1 } });
    const r1 = await row(s.paid.id);
    expect(r1.lookups_since_send).toBe(1);
    expect(r1.next_lookup_at.getTime() - r1.uncertain_at.getTime()).toBe(26 * H);
    h.clock.advance(H);
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { MANUAL_RECONCILIATION: 1 } });
    expect(await row(s.paid.id)).toMatchObject({ status: 'MANUAL_RECONCILIATION', last_error_code: 'LOOKUP_THRESHOLD', next_lookup_at: null });
  });

  it('OD-5 / NR-4 the round ends without waiting for an unknown item (PARTIALLY_SUBMITTED, unknownCount); the lookup that finds it makes the version SUBMITTED', async () => {
    const s = await scenario();
    await faults(['TIMEOUT_AFTER_CREATE']); // created at the carrier, the answer lost
    const d = await h.http().post(`/export-versions/${s.versionId}/dispatch`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: account.id });
    expect(d.status, JSON.stringify(d.body)).toBe(202);
    const jobs = (await admin.query<{ payload: { dispatchItemId: string } }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.submit_item' AND payload->>'dispatchId' = $2", [world.a.id, d.body.dispatchId])).rows;
    const outcomes = [];
    for (const j of jobs) outcomes.push((await h.app.get(ProcessDispatchItem).execute(world.a.id, j.payload.dispatchItemId)).outcome);
    expect(outcomes.sort()).toEqual(['SUCCEEDED', 'UNKNOWN_NEEDS_RECONCILIATION']); // one try each: the round did not wait
    const versionStatus = async () => (await admin.query('SELECT status FROM order_export_versions WHERE id = $1', [s.versionId])).rows[0].status;
    expect(await versionStatus()).toBe('PARTIALLY_SUBMITTED');
    const view = (await h.http().get(`/export-versions/${s.versionId}/submissions`).set(bearer(owner))).body;
    expect(view.unknownCount).toBe(1);
    const completed = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.dispatch_completed' AND entity_id = $2", [world.a.id, d.body.dispatchId])).rows[0].data;
    expect(completed).toMatchObject({ status: 'PARTIALLY_SUBMITTED', unknownCount: 1 });
    const unknownId = (await admin.query<{ id: string }>("SELECT id FROM carrier_batch_results WHERE version_id = $1 AND status = 'UNKNOWN_NEEDS_RECONCILIATION'", [s.versionId])).rows[0]!.id;
    await isolate(unknownId);
    h.clock.advance(31 * S);
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { SUCCEEDED: 1 }, versionsSubmitted: 1 });
    expect(await versionStatus()).toBe('SUBMITTED');
    expect((await admin.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.version_completed' AND entity_id = $2", [world.a.id, s.versionId])).rows[0].n).toBe(1);
  });

  it('two runs at once never look the same row up twice (SKIP LOCKED and the lease)', async () => {
    const s = await scenario();
    await faults(['TIMEOUT_BEFORE_CREATE', 'LOOKUP_UNAVAILABLE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    await isolate((await row(s.paid.id)).id);
    h.clock.advance(31 * S);
    const c0 = calls();
    const [a, b] = await Promise.all([run(), run()]);
    expect(a.claimed + b.claimed).toBe(1);
    expect(calls().lookup - c0.lookup).toBe(1);
  });

  it('ONE-67 a claim is the run’s token: a row re-claimed by another run is not looked up by the first; one failing row is deferred and the others go on', async () => {
    const s = await scenario();
    await faults(['TIMEOUT_BEFORE_CREATE', 'TIMEOUT_BEFORE_CREATE', 'LOOKUP_UNAVAILABLE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const [a, b] = [(await row(s.paid.id)).id as string, (await row(s.deposit.id)).id as string];
    await admin.query("UPDATE carrier_batch_results SET next_lookup_at = now() + interval '100 years' WHERE tenant_id = $1 AND status = 'UNKNOWN_NEEDS_RECONCILIATION' AND id <> ALL($2::uuid[])", [world.a.id, [a, b]]);
    h.clock.advance(31 * S);
    // A lapsed claim: the row now carries another run's token, so the first run's token does nothing.
    await admin.query("UPDATE carrier_batch_results SET lookup_lease_until = now() + interval '1 minute' WHERE id = $1", [a]);
    const c0 = calls();
    expect(await h.app.get(SubmitApprovedItem).lookupDue({ tenantId: world.a.id, userId: null }, a, new Date(h.clock.now()))).toBeNull();
    expect(calls().lookup).toBe(c0.lookup);
    await admin.query('UPDATE carrier_batch_results SET lookup_lease_until = NULL WHERE id = $1', [a]);
    // One row throws: it is released and waits an hour; the other is looked up in the same run.
    const submitter = h.app.get(SubmitApprovedItem);
    const original = submitter.lookupDue.bind(submitter);
    Object.defineProperty(submitter, 'lookupDue', { value: (act: typeof actor, id: string, claim: Date) => (id === a ? Promise.reject(new Error('boom')) : original(act, id, claim)), configurable: true });
    try {
      expect(await run()).toMatchObject({ claimed: 2, outcomes: { ERROR: 1, UNKNOWN_NEEDS_RECONCILIATION: 1 } });
    } finally {
      Object.defineProperty(submitter, 'lookupDue', { value: original, configurable: true });
    }
    const deferred = await row(s.paid.id);
    expect(deferred.lookup_lease_until).toBeNull();
    expect(deferred.next_lookup_at.getTime()).toBe(h.clock.now() + H);
  });

  it('a row whose shipping account is disabled is not looked up with it: it waits an hour', async () => {
    const s = await scenario();
    const other = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHTK', displayName: `GHTK ${randomUUID().slice(0, 6)}`, simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
    await h.http().post(`/shipping-accounts/${other.id}/simulator/faults`).set(bearer(owner)).send({ faults: ['TIMEOUT_BEFORE_CREATE'] });
    expect(await h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId: s.paid.id, shippingAccountId: other.id })).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    await isolate((await row(s.paid.id)).id);
    expect((await h.http().post(`/shipping-accounts/${other.id}/disable`).set(bearer(owner))).status).toBeLessThan(300);
    h.clock.advance(31 * S);
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { SKIPPED: 1 } });
    const r = await row(s.paid.id);
    expect(r).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', lookup_lease_until: null });
    expect(r.next_lookup_at.getTime()).toBe(h.clock.now() + H);
  });

  const audits = async (resultId: string) =>
    (await admin.query<{ action: string; data: Record<string, unknown> }>("SELECT action, data FROM audit_logs WHERE tenant_id = $1 AND entity_id = $2 AND action IN ('shipping.submission_result', 'carrier.reconciliation_requested') ORDER BY seq", [world.a.id, resultId])).rows;
  const openRequests = async (resultId: string) => (await admin.query<{ requested_by: string | null; reason: string }>("SELECT requested_by, reason FROM carrier_reconciliation_requests WHERE result_id = $1 AND status = 'OPEN'", [resultId])).rows;
  /** An account of its own, so that switching it off touches no other test. */
  const ownAccount = async () =>
    (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHTK', displayName: `GHTK ${randomUUID().slice(0, 6)}`, simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
  const unknownOn = async (a: ShippingAccountRow, approvalItemId: string, faultList: string[]) => {
    await h.http().post(`/shipping-accounts/${a.id}/simulator/faults`).set(bearer(owner)).send({ faults: faultList });
    expect(await h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId, shippingAccountId: a.id })).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const id = (await row(approvalItemId)).id as string;
    await isolate(id);
    return id;
  };
  const disable = async (a: ShippingAccountRow) => expect((await h.http().post(`/shipping-accounts/${a.id}/disable`).set(bearer(owner))).status).toBe(200);
  const enable = (a: ShippingAccountRow) => admin.query("UPDATE shipping_accounts SET status = 'active', disabled_at = NULL WHERE id = $1", [a.id]); // LSC has no way to do it
  const simOf = (a: ShippingAccountRow) => h.app.get(CarrierAdapters).for(a) as SimulatedCarrier;

  it('ONE-75 a row whose account is gone for more than 24 hours becomes a case for a person: one more slot after an interruption, then one request; nothing is called or sent', async () => {
    const s = await scenario();
    const other = await ownAccount();
    const id = await unknownOn(other, s.paid.id, ['TIMEOUT_BEFORE_CREATE']);
    await disable(other);
    const c0 = { ...simOf(other).calls };
    const before = (await audits(id)).length;
    h.clock.advance(25 * H); // no run for a day: the first impossible attempt leaves one more slot (OD-1)
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { SKIPPED: 1 } });
    expect(await row(s.paid.id)).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', last_error_code: 'LOOKUP_NOT_POSSIBLE', lookups_since_send: 0, lookup_lease_until: null });
    expect(await openRequests(id)).toEqual([]);
    h.clock.advance(H);
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { MANUAL_RECONCILIATION: 1 } });
    expect(await row(s.paid.id)).toMatchObject({ status: 'MANUAL_RECONCILIATION', last_error_code: 'LOOKUP_THRESHOLD_NO_ACCOUNT', lookups_since_send: 0, next_lookup_at: null, lookup_lease_until: null });
    expect(await openRequests(id)).toEqual([{ requested_by: null, reason: 'LOOKUP_THRESHOLD_NO_ACCOUNT' }]);
    expect((await audits(id)).slice(before).map((a) => a.action)).toEqual(['shipping.submission_result', 'carrier.reconciliation_requested']);
    expect(simOf(other).calls).toEqual(c0);
    // It is no evidence of absence, and the item is not sent again, also when its account works again.
    expect((await admin.query('SELECT absence_verified_at FROM carrier_batch_results WHERE id = $1', [id])).rows[0].absence_verified_at).toBeNull();
    await enable(other);
    expect(await h.app.get(SubmitApprovedItem).execute({ tenantId: world.a.id, userId: null }, { approvalItemId: s.paid.id, shippingAccountId: other.id })).toMatchObject({ outcome: 'MANUAL_RECONCILIATION' });
    expect((await row(s.paid.id)).status).toBe('MANUAL_RECONCILIATION');
    expect(simOf(other).calls).toEqual(c0);
  });

  it('ONE-75 before the 24 hours the row only waits; an account that works again is looked up, and the lookup decides', async () => {
    const s = await scenario();
    const other = await ownAccount();
    await unknownOn(other, s.paid.id, ['TIMEOUT_AFTER_CREATE']); // the parcel exists at the carrier
    await disable(other);
    for (const hours of [1, 1, 20]) {
      h.clock.advance(hours * H + S);
      expect(await run()).toMatchObject({ claimed: 1, outcomes: { SKIPPED: 1 } });
    }
    expect(await row(s.paid.id)).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', last_error_code: 'LOOKUP_NOT_POSSIBLE' });
    await enable(other);
    h.clock.advance(3 * H); // past the 24 hours, but the account answers now
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { SUCCEEDED: 1 } });
    expect(await row(s.paid.id)).toMatchObject({ status: 'SUCCEEDED', last_error_code: null });
  });

  it('ONE-75 a lookup that was made before the account went away counts as the earlier attempt', async () => {
    const s = await scenario();
    const other = await ownAccount();
    await unknownOn(other, s.paid.id, ['TIMEOUT_BEFORE_CREATE', 'LOOKUP_UNAVAILABLE']);
    h.clock.advance(31 * S);
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { UNKNOWN_NEEDS_RECONCILIATION: 1 } });
    await disable(other);
    h.clock.advance(24 * H);
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { MANUAL_RECONCILIATION: 1 } });
    expect(await row(s.paid.id)).toMatchObject({ last_error_code: 'LOOKUP_THRESHOLD_NO_ACCOUNT', lookups_since_send: 1 });
  });

  it('ONE-75 a row whose carrier has no adapter waits and ends in the same way', async () => {
    const s = await scenario();
    const id = await unknownOn(await ownAccount(), s.paid.id, ['TIMEOUT_BEFORE_CREATE']);
    const adapters = h.app.get(CarrierAdapters);
    Object.defineProperty(adapters, 'for', { value: () => undefined, configurable: true });
    try {
      h.clock.advance(31 * S);
      expect(await run()).toMatchObject({ claimed: 1, outcomes: { SKIPPED: 1 } });
      h.clock.advance(24 * H);
      expect(await run()).toMatchObject({ claimed: 1, outcomes: { MANUAL_RECONCILIATION: 1 } });
    } finally {
      Reflect.deleteProperty(adapters, 'for'); // the method of the class shows again
    }
    expect(await openRequests(id)).toEqual([{ requested_by: null, reason: 'LOOKUP_THRESHOLD_NO_ACCOUNT' }]);
  });

  it('ONE-76 a lookup that fails inside LSC each time (the carrier names a waybill that another row has) ends with a person too; the other rows of the run are handled', async () => {
    const s = await scenario();
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    const taken = (await admin.query<{ waybill: string }>('SELECT waybill FROM carrier_batch_results WHERE approval_item_id = $1', [s.paid.id])).rows[0]!.waybill;
    await faults(['TIMEOUT_AFTER_CREATE']);
    expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const id = (await row(s.deposit.id)).id as string;
    await isolate(id);
    const original = simOf(account).findByClientCode.bind(simOf(account));
    const adapter = simOf(account);
    Object.defineProperty(adapter, 'findByClientCode', { value: (ctx: never, code: string) => Promise.resolve({ kind: 'FOUND', ref: { waybill: taken, clientOrderCode: code }, codAccepted: '300000' }), configurable: true });
    const logged = vi.spyOn(Logger.prototype, 'error').mockImplementation(() => undefined);
    try {
      h.clock.advance(31 * S);
      expect(await run()).toMatchObject({ claimed: 1, outcomes: { ERROR: 1 } });
      const lines = logged.mock.calls.map((c) => c.map(String).join(' ')).filter((l) => l.includes(id));
      expect(lines).toHaveLength(1);
      expect(lines[0]).toMatch(new RegExp(`^lookup of carrier row ${id} failed: \\w+( \\w+)?$`)); // class and code: the message and its values are not in it
      expect(await row(s.deposit.id)).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', last_error_code: 'LOOKUP_ERROR', lookups_since_send: 0, lookup_lease_until: null });
      h.clock.advance(24 * H);
      const t = await scenario();
      await faults(['TIMEOUT_BEFORE_CREATE']);
      expect(await submit(t.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
      const second = (await row(t.paid.id)).id as string;
      await admin.query('UPDATE carrier_batch_results SET next_lookup_at = $2 WHERE id = ANY($1::uuid[])', [[id, second], new Date(h.clock.now() - S)]);
      // The same failure moves the first row; the second one is still inside its 24 hours and only waits.
      expect(await run()).toMatchObject({ claimed: 2, outcomes: { MANUAL_RECONCILIATION: 1, ERROR: 1 } });
      expect(await row(s.deposit.id)).toMatchObject({ status: 'MANUAL_RECONCILIATION', last_error_code: 'LOOKUP_THRESHOLD_ERROR' });
      expect(await openRequests(id)).toEqual([{ requested_by: null, reason: 'LOOKUP_THRESHOLD_ERROR' }]);
      expect(await row(t.paid.id)).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', last_error_code: 'LOOKUP_ERROR' });
      await isolate(randomUUID());
    } finally {
      logged.mockRestore();
      Object.defineProperty(adapter, 'findByClientCode', { value: original, configurable: true });
    }
  });

  it('ONE-76 a failure of a run whose claim has passed to another run changes nothing', async () => {
    const s = await scenario();
    await faults(['TIMEOUT_BEFORE_CREATE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const id = (await row(s.paid.id)).id as string;
    await isolate(id);
    h.clock.advance(25 * H);
    const theirs = new Date(h.clock.now() + 90 * S);
    await admin.query('UPDATE carrier_batch_results SET lookup_lease_until = $2, lookups_since_send = 1 WHERE id = $1', [id, theirs]);
    expect(await h.app.get(SubmitApprovedItem).lookupFailed({ tenantId: world.a.id, userId: null }, id, new Date(h.clock.now()))).toBeNull();
    expect(await row(s.paid.id)).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', lookup_lease_until: theirs });
    expect(await openRequests(id)).toEqual([]);
    await isolate(randomUUID());
  });

  it('E-4 with a visibility delay: an ABSENT before the delay has passed since the last send is no evidence; after it, it is', async () => {
    const adapter = sim();
    const declared = adapter.capabilities;
    try {
      Object.defineProperty(adapter, 'capabilities', { value: { ...declared, absenceProof: { visibilityDelayMs: 5 * M } }, configurable: true });
      const s = await scenario();
      await faults(['TIMEOUT_BEFORE_CREATE', 'TIMEOUT_BEFORE_CREATE']);
      expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
      await isolate((await row(s.paid.id)).id);
      h.clock.advance(31 * S); // 30 s after the send: inside the 5-minute delay
      expect(await run()).toMatchObject({ outcomes: { MANUAL_RECONCILIATION: 1 } });
      expect((await row(s.paid.id)).last_error_code).toBe('ABSENT_NOT_VERIFIED');
      expect(await submit(s.deposit.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
      await isolate((await row(s.deposit.id)).id);
      h.clock.advance(6 * M); // the job was late: the delay has passed
      expect(await run()).toMatchObject({ outcomes: { FAILED_RETRYABLE: 1 } });
    } finally {
      Object.defineProperty(adapter, 'capabilities', { value: declared, configurable: true });
    }
  });

  it('ONE-67 the row of a worker that died stays alone while its lease runs; after that another worker takes it', async () => {
    const s = await scenario();
    await faults(['TIMEOUT_AFTER_CREATE']);
    expect(await submit(s.paid.id)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    const id = (await row(s.paid.id)).id as string;
    await isolate(id);
    h.clock.advance(31 * S);
    // The first half of a run, and nothing after it: the claim is committed, the worker is gone.
    const now = h.clock.now();
    const claimed = await h.app.get(TransactionRunner).inTenant({ tenantId: world.a.id, userId: null }, (t) => h.app.get(CarrierResultRepository).claimDueLookups(t, new Date(now), new Date(now + LOOKUP_LEASE_MS), 50));
    expect(claimed).toEqual([id]);
    const c0 = calls();
    h.clock.advance(LOOKUP_LEASE_MS - S);
    expect(await run()).toMatchObject({ claimed: 0 });
    expect(calls()).toEqual(c0);
    h.clock.advance(S);
    expect(await run()).toMatchObject({ claimed: 1, outcomes: { SUCCEEDED: 1 } });
    expect(calls().lookup - c0.lookup).toBe(1);
  });

  const round = async (versionId: string) => {
    const d = await h.http().post(`/export-versions/${versionId}/dispatch`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: account.id });
    expect(d.status, JSON.stringify(d.body)).toBe(202);
    const jobs = (await admin.query<{ payload: { dispatchItemId: string } }>("SELECT payload FROM outbox_events WHERE tenant_id = $1 AND topic = 'carrier.submit_item' AND payload->>'dispatchId' = $2", [world.a.id, d.body.dispatchId])).rows;
    expect(jobs).toHaveLength(2);
    return jobs.map((j) => () => h.app.get(ProcessDispatchItem).execute(world.a.id, j.payload.dispatchItemId));
  };
  const statusOf = async (versionId: string) => (await admin.query<{ status: string }>('SELECT status FROM order_export_versions WHERE id = $1', [versionId])).rows[0]!.status;

  it('ONE-68 a round in which nothing is known to have succeeded is PARTIALLY_SUBMITTED with the number of unknown rows, never SUBMITTED', async () => {
    const s = await scenario();
    await faults(['TIMEOUT_AFTER_CREATE', 'TIMEOUT_AFTER_CREATE']);
    for (const process of await round(s.versionId)) expect((await process()).outcome).toBe('UNKNOWN_NEEDS_RECONCILIATION');
    expect(await statusOf(s.versionId)).toBe('PARTIALLY_SUBMITTED');
    expect((await h.http().get(`/export-versions/${s.versionId}/submissions`).set(bearer(owner))).body.unknownCount).toBe(2);
    await isolate(randomUUID());
  });

  it('ONE-68 the lookup that finds the last unknown row while the round is ending: the round has read the rows already, the lookup waits for the version and completes it', async () => {
    const s = await scenario();
    await faults(['TIMEOUT_AFTER_CREATE']);
    const [first, last] = await round(s.versionId);
    expect(await first!()).toEqual({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION', dispatchCompleted: false });
    await isolate((await admin.query<{ id: string }>("SELECT id FROM carrier_batch_results WHERE version_id = $1 AND status = 'UNKNOWN_NEEDS_RECONCILIATION'", [s.versionId])).rows[0]!.id);
    h.clock.advance(31 * S);
    const held = holdNext(h.app.get(CarrierResultRepository), 'listForVersion'); // the version is locked, one row was still unknown
    const ending = last!();
    const pid = await held.pid;
    const looking = run();
    await lockProbe(admin).waitsFor(pid);
    held.release();
    expect(await ending).toEqual({ outcome: 'SUCCEEDED', dispatchCompleted: true });
    expect(await looking).toMatchObject({ claimed: 1, outcomes: { SUCCEEDED: 1 }, versionsSubmitted: 1 });
    expect(await statusOf(s.versionId)).toBe('SUBMITTED');
    expect((await admin.query("SELECT data->>'status' AS status FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.dispatch_completed' AND data->>'versionId' = $2", [world.a.id, s.versionId])).rows).toEqual([{ status: 'PARTIALLY_SUBMITTED' }]);
  });
});
