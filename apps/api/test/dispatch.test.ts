import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { SubmissionGate } from '../src/modules/exports/application/submission-gate';
import { MAX_TRIES, ProcessDispatchItem, RetryLaterError } from '../src/modules/shipping/application/dispatch';
import { RunDueLookups } from '../src/modules/shipping/application/lookups';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { lockProbe } from './support/locks';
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

  /**
   * The queue can hold one event twice: after a replay, after a change of the queue, or when BullMQ takes a running job for
   * lost. Both deliveries count tries on the same item, so one can close it while the other still waits for the carrier.
   */
  describe('SHP-05 a waybill that comes after its round has ended', () => {
    afterEach(() => vi.restoreAllMocks());

    const itemsOf = async (dispatchId: string) => (await admin.query<{ id: string }>('SELECT id FROM carrier_dispatch_items WHERE dispatch_id = $1 ORDER BY id', [dispatchId])).rows.map((r) => r.id);
    const run = (itemId: string) => h.app.get(ProcessDispatchItem).execute(world.a.id, itemId);
    /** One delivery with its retries. */
    const deliver = async (itemId: string) => {
      for (;;) {
        try {
          return await run(itemId);
        } catch (err) {
          if (!(err instanceof RetryLaterError)) throw err;
        }
      }
    };
    const signal = () => {
      let fire!: () => void;
      return { wait: new Promise<void>((r) => (fire = r)), fire: () => fire() };
    };
    /** The next order reaches the carrier, and the answer comes back only after `answer()`. */
    const slowCarrier = () => {
      const carrier = sim();
      const create = carrier.createOrder.bind(carrier);
      const [arrived, released] = [signal(), signal()];
      vi.spyOn(carrier, 'createOrder').mockImplementationOnce(async (ctx, draft) => {
        const result = await create(ctx, draft);
        arrived.fire();
        await released.wait;
        return result;
      });
      return { arrived: arrived.wait, answer: released.fire };
    };
    const completions = async (versionId: string) =>
      (await admin.query<{ data: unknown }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.version_completed' AND entity_id = $2", [world.a.id, versionId])).rows.map((r) => r.data);
    /** The next delivery ends right after it has stored its waybill. */
    const dieAfterStoring = () => {
      const submit = h.app.get(SubmitApprovedItem);
      const execute = submit.execute.bind(submit);
      return vi.spyOn(submit, 'execute').mockImplementationOnce(async (...args) => {
        await execute(...args);
        throw new Error('the worker died');
      });
    };
    /** An item waits at the carrier while its event is delivered again: the second delivery sends nothing and closes the item. */
    const doubled = async (item: string, roundEnds: boolean) => {
      const before = sim().calls.create;
      const carrier = slowCarrier();
      const waiting = run(item);
      await carrier.arrived;
      expect(await deliver(item)).toEqual({ outcome: 'IN_PROGRESS', dispatchCompleted: roundEnds });
      expect(sim().calls.create - before).toBe(1);
      return { waiting, answer: carrier.answer };
    };
    /** The first item is done, so closing the doubled one ends the round. */
    const closedTooEarly = async (p: { fault?: string; dies?: boolean } = {}) => {
      const s = await scenario();
      if (p.fault) await faults([p.fault]);
      const [a, b] = await itemsOf((await dispatch(s.versionId)).body.dispatchId as string);
      const firstOutcome = (await run(a!)).outcome;
      if (p.dies) dieAfterStoring();
      const late = await doubled(b!, true);
      expect(await status(s.versionId)).toBe('PARTIALLY_SUBMITTED');
      return { ...late, versionId: s.versionId, item: b!, firstOutcome };
    };
    const lastRound = async (versionId: string) =>
      ((await h.http().get(`/export-versions/${versionId}/submissions`).set(bearer(owner))).body as { dispatches: { succeededCount: number; notSubmittedCount: number; items: { outcome: string }[] }[] }).dispatches.at(-1)!;

    it('the version becomes SUBMITTED once every approved item has a waybill', async () => {
      const c = await closedTooEarly();
      expect(await completions(c.versionId)).toEqual([]);
      c.answer();
      expect(await c.waiting).toEqual({ outcome: 'SUCCEEDED', dispatchCompleted: false });
      expect(await status(c.versionId)).toBe('SUBMITTED');
      expect(await completions(c.versionId)).toEqual([{ by: 'LATE_ANSWER' }]);
      const events = (await h.http().get(`/export-versions/${c.versionId}`).set(bearer(owner))).body.events.map((e: { toStatus: string }) => e.toStatus);
      expect(events.slice(-3)).toEqual(['SUBMITTING', 'PARTIALLY_SUBMITTED', 'SUBMITTED']);
      expect(await lastRound(c.versionId)).toMatchObject({ succeededCount: 1, notSubmittedCount: 1 }); // how that round ended
    });

    it('two late waybills at the same moment: the version is completed once', async () => {
      const s = await scenario();
      const [a, b] = await itemsOf((await dispatch(s.versionId)).body.dispatchId as string);
      const [first, second] = [await doubled(a!, false), await doubled(b!, true)];
      expect(await status(s.versionId)).toBe('PARTIALLY_SUBMITTED');
      first.answer();
      second.answer();
      expect((await Promise.all([first.waiting, second.waiting])).map((r) => r.outcome)).toEqual(['SUCCEEDED', 'SUCCEEDED']);
      expect(await status(s.versionId)).toBe('SUBMITTED');
      expect(await completions(s.versionId)).toEqual([{ by: 'LATE_ANSWER' }]);
    });

    it.each(['the answer itself', 'a repeat after the worker died'] as const)('it comes while the round is just being ended: %s waits for that, and then completes the version', async (who) => {
      const s = await scenario();
      const [a, b] = await itemsOf((await dispatch(s.versionId)).body.dispatchId as string);
      const dies = who === 'a repeat after the worker died';
      if (dies) dieAfterStoring();
      const late = await doubled(b!, false);
      // The other item ends the round. It has read the results without the late waybill, and is held before it writes the status.
      const gate = h.app.get(SubmissionGate);
      const finish = gate.finishSubmission.bind(gate);
      const [held, goOn] = [signal(), signal()];
      let backend = 0;
      vi.spyOn(gate, 'finishSubmission').mockImplementationOnce(async (t, ...rest) => {
        backend = (await queryOne(t, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid', []))!.pid;
        held.fire();
        await goOn.wait;
        return finish(t, ...rest);
      });
      const ending = run(a!);
      await held.wait;
      late.answer();
      if (dies) await expect(late.waiting).rejects.toThrow('the worker died');
      const last = dies ? run(b!) : late.waiting;
      await lockProbe(admin).waitsFor(backend).finally(goOn.fire);
      expect(await ending).toEqual({ outcome: 'SUCCEEDED', dispatchCompleted: true });
      expect((await last).dispatchCompleted).toBe(false);
      expect(await status(s.versionId)).toBe('SUBMITTED');
      expect(await completions(s.versionId)).toEqual([{ by: 'LATE_ANSWER' }]);
    });

    it('it comes while the round is still open: the item and the counts of the round are right as well', async () => {
      const s = await scenario();
      const [a, b] = await itemsOf((await dispatch(s.versionId)).body.dispatchId as string);
      const late = await doubled(b!, false);
      late.answer();
      expect(await late.waiting).toEqual({ outcome: 'SUCCEEDED', dispatchCompleted: false });
      expect(await run(a!)).toEqual({ outcome: 'SUCCEEDED', dispatchCompleted: true });
      expect(await status(s.versionId)).toBe('SUBMITTED');
      expect(await lastRound(s.versionId)).toMatchObject({ succeededCount: 2, notSubmittedCount: 0, items: [{ outcome: 'SUCCEEDED' }, { outcome: 'SUCCEEDED' }] });
      expect(await completions(s.versionId)).toEqual([]);
    });

    it('the worker dies between storing the waybill and ending its job: the repeat completes the version, once', async () => {
      const c = await closedTooEarly({ dies: true });
      c.answer();
      await expect(c.waiting).rejects.toThrow('the worker died');
      expect(await status(c.versionId)).toBe('PARTIALLY_SUBMITTED');
      for (let i = 0; i < 2; i++) expect(await run(c.item)).toEqual({ outcome: 'IN_PROGRESS', dispatchCompleted: false });
      expect(await status(c.versionId)).toBe('SUBMITTED');
      expect(await completions(c.versionId)).toEqual([{ by: 'LATE_ANSWER' }]);
    });

    it('an item that failed for good keeps the version PARTIALLY_SUBMITTED', async () => {
      const c = await closedTooEarly({ fault: 'REJECT' });
      expect(c.firstOutcome).toBe('FAILED_FINAL');
      c.answer();
      expect((await c.waiting).outcome).toBe('SUCCEEDED');
      expect(await status(c.versionId)).toBe('PARTIALLY_SUBMITTED');
      expect(await completions(c.versionId)).toEqual([]);
    });

    it.each(['before', 'after'] as const)('it comes %s the end of a second round: that round ends by itself, and the version is SUBMITTED in the end', async (when) => {
      const c = await closedTooEarly({ fault: 'HTTP_5XX' });
      expect(c.firstOutcome).toBe('UNKNOWN_NEEDS_RECONCILIATION');
      h.clock.advance(31_000);
      expect((await h.app.get(RunDueLookups).execute({ tenantId: world.a.id, userId: null })).outcomes).toEqual({ FAILED_RETRYABLE: 1 });
      const again = await retry(c.versionId);
      expect(again.body, JSON.stringify(again.body)).toMatchObject({ kind: 'RETRY_FAILED', itemCount: 1 }); // the item at the carrier is left alone
      const [second] = await itemsOf(again.body.dispatchId as string);
      const endRound = async (expected: string) => {
        expect(await run(second!)).toEqual({ outcome: 'SUCCEEDED', dispatchCompleted: true });
        expect(await status(c.versionId)).toBe(expected);
      };
      if (when === 'after') await endRound('PARTIALLY_SUBMITTED');
      c.answer();
      expect((await c.waiting).outcome).toBe('SUCCEEDED');
      if (when === 'before') {
        expect(await status(c.versionId)).toBe('SUBMITTING');
        await endRound('SUBMITTED');
      }
      expect(await status(c.versionId)).toBe('SUBMITTED');
      expect(await completions(c.versionId)).toEqual(when === 'after' ? [{ by: 'LATE_ANSWER' }] : []);
    });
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
