import { randomBytes, randomInt, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CarrierAdapters, type ShippingAccountRow } from '../../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../../src/modules/shipping/application/submit-approved-item';
import { clientOrderCode } from '../../src/modules/shipping/domain/carrier';
import type { SimulatedCarrier } from '../../src/modules/shipping/infrastructure/simulated-carrier';
import { assertTargetDatabase, auditChain, backendActivity, failureOf, measure, NotReached, poolActivity, read, report, runTag, Session, taggedHarness, track, trackActivitiesSources, waitBlocked, whenMeasured, type Row } from '../support/concurrency';
import { approvedScenario } from '../support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld } from '../support/world';

/**
 * K1a (TF-1), R and I only: worker A holds a submission whose carrier call is still running when its
 * lease is expired; worker B takes the row over and records an outcome; A then finishes and records its own.
 * The simulator's create is held by an uncommitted carrier_sim_orders row of S with the same client code
 * (unique index), so A really is inside the carrier call. The lease is expired by an admin UPDATE.
 * The test only collects and prints: the report writer classifies the run from the persisted readings
 * L1 (before B), L2 (X, while A still waits) and L3 (Y, after A ended and its pool shows no open transaction).
 * Each of those readings records its query, parameters, connection and times; `marks` records the order of the
 * steps as this test process saw them (not server commit times).
 */
describe('K1a a worker whose lease expired still records its result', () => {
  let admin: pg.Pool;
  let h: Harness;
  let t1: Harness;
  let t2: Harness;
  const tag = runTag('k1a');

  beforeAll(async () => {
    admin = adminPool();
    report('K1a', { database: await assertTargetDatabase(admin), tag });
    h = await createHarness();
    t1 = await taggedHarness(`${tag}-T1`);
    t2 = await taggedHarness(`${tag}-T2`);
  });
  afterAll(async () => {
    await t2?.close();
    await t1?.close();
    await h?.close();
    await admin?.end();
  });

  it('K1a TF-1: A (lease expired) records SUCCEEDED over the FAILED_RETRYABLE that B recorded after taking the row', async () => {
    const world = await createWorld(admin, 'k1a');
    const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `TEST-${randomUUID().slice(0, 8)}`, displayName: 'TEST page' })).body as { id: string }).id;
    const accRes = await h
      .http()
      .post('/shipping-accounts')
      .set(bearer(owner))
      .send({ carrierCode: 'GHTK', displayName: 'TEST GHTK simulated', simulated: true, pickup: { name: 'TEST Kho', phone: '0901234567', addressLine: '12 TEST', provinceCode: '01', wardCode: '00004' } });
    expect(accRes.status, JSON.stringify(accRes.body)).toBe(201);
    const account = accRes.body as ShippingAccountRow;
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const item = s.paid;
    const code = clientOrderCode(world.a.id, item.exportItemId);
    const actor = { tenantId: world.a.id, userId: world.a.owner.id };
    const simA = t1.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
    const simB = t2.app.get(CarrierAdapters).for(account) as SimulatedCarrier;
    const draftWaybill = `SIMTESTK1A${String(randomInt(0, 10 ** 9)).padStart(9, '0')}`;
    const appA = `${tag}-T1`;
    const appS = `${tag}-S`;

    /** Q-RESULT: the five compared fields, then the three recorded only. Values stay as read (NULL stays NULL). */
    const resultSql = `SELECT id, status, waybill, cod_accepted::text AS cod_accepted, last_error_code, exception_code, updated_at, lease_until, attempts
             FROM carrier_batch_results WHERE tenant_id = $1 AND export_item_id = $2`;
    const resultParams = [world.a.id, item.exportItemId];
    const result = async (): Promise<Row[]> => (await admin.query(resultSql, resultParams)).rows as Row[];

    const marks: { seq: number; event: string; at: string }[] = [];
    const mark = (event: string): string => {
      const at = new Date().toISOString();
      marks.push({ seq: marks.length + 1, event, at });
      return at;
    };
    const simOrder = () =>
      measure('Q-SIM', async () =>
        (await admin.query('SELECT count(*)::int AS n, min(waybill) AS waybill FROM carrier_sim_orders WHERE tenant_id = $1 AND shipping_account_id = $2 AND client_order_code = $3', [world.a.id, account.id, code])).rows[0] as { n: number; waybill: string | null },
      );
    const succeededRows = () =>
      measure('SUCCEEDED rows', () => read.count(admin, "SELECT count(*) AS n FROM carrier_batch_results WHERE tenant_id = $1 AND export_item_id = $2 AND status = 'SUCCEEDED'", [world.a.id, item.exportItemId]));
    const auditAfter = (seq: string) =>
      measure('Q-AUDITROW', async () =>
        (
          await admin.query(
            `SELECT seq, occurred_at, action, entity_type, entity_id, data->>'status' AS status, data->>'errorCode' AS error_code, data->>'waybill' AS waybill, actor_user_id
               FROM audit_logs WHERE tenant_id = $1 AND seq > $2 ORDER BY seq`,
            [world.a.id, seq],
          )
        ).rows as Row[],
      );

    /** What was observed, printed once at the end, also when a point is not reached. */
    const seen: Record<string, unknown> = { ids: { tenant: world.a.id, exportItem: item.exportItemId, shippingAccount: account.id, clientOrderCode: code, sWaybill: draftWaybill } };

    seen.marks = marks;

    seen.trackActivities = await trackActivitiesSources(admin);
    const baseline = await measure('Q-AUDITBASE', async () => (await admin.query<{ baseline_seq: string }>('SELECT coalesce(max(seq), 0)::bigint AS baseline_seq FROM audit_logs WHERE tenant_id = $1', [world.a.id])).rows[0]!.baseline_seq);
    // One client of the admin pool takes every recorded reading, so that its identity can be stated (Q-CONN).
    const reader = await admin.connect();
    const reading = async (link: string) => {
      const session = await measure(
        `Q-CONN ${link}`,
        async () => (await reader.query(`SELECT pg_backend_pid() AS pid, current_user AS "user", current_database() AS database, current_setting('application_name') AS application_name`)).rows[0] as Row,
      );
      const sentAt = mark(`${link} sent`);
      const rows = await measure(`Q-RESULT ${link}`, async () => (await reader.query(resultSql, resultParams)).rows as Row[]);
      const returnedAt = mark(`${link} returned`);
      return { link, sql: resultSql, params: resultParams, connection: { pool: 'admin', session }, sentAt, returnedAt, rows };
    };
    seen.B0 = { baseline, audit: await auditChain(admin, world.a.id), simOrder: await simOrder(), succeededRows: await succeededRows(), result: await reading('before S') };
    report('K1a state-before', seen.B0 as Record<string, unknown>);

    const S = await Session.open(appS).catch((e: unknown) => {
      reader.release();
      throw e;
    });
    let open = true;
    try {
      await S.query('INSERT INTO carrier_sim_orders (tenant_id, shipping_account_id, client_order_code, waybill, cod_amount, draft_hash, is_simulated) VALUES ($1, $2, $3, $4, 0, $5, true)', [
        world.a.id,
        account.id,
        code,
        draftWaybill,
        randomBytes(32).toString('hex'),
      ]);
      const sPid = await S.pid();
      mark('S holds its row');
      let aEnded = false;
      mark('A started');
      const a = track('A', () => t1.app.get(SubmitApprovedItem).execute(actor, { approvalItemId: item.id, shippingAccountId: account.id })).then((o) => {
        aEnded = true;
        mark('A ended');
        return o;
      });

      // P1: A waits on S, and its row is REQUESTING.
      const wA = await waitBlocked(admin, tag, appA, appS);
      const aPid = wA.waiter.pid;
      const atP1 = (await backendActivity(admin, appA, aPid))[0];
      const rowAtP1 = await result();
      seen.P1 = { sPid, aPid, waiter: wA.waiter, activity: atP1, row: rowAtP1 };
      expect(rowAtP1).toHaveLength(1);
      expect(rowAtP1[0]!.status).toBe('REQUESTING');
      mark('P1 observed');

      // P2: the one approved write, lease_until of this test row only, on this run's temporary database.
      const upd = await admin.query("UPDATE carrier_batch_results SET lease_until = clock_timestamp() - interval '1 second' WHERE id = $1 AND tenant_id = $2 AND status = 'REQUESTING'", [rowAtP1[0]!.id, world.a.id]);
      seen.P2 = { updatedRows: upd.rowCount };
      expect(upd.rowCount).toBe(1);
      mark('P2 update returned');
      seen.leaseAfterP2 = await measure('lease after P2', async () => (await admin.query('SELECT coalesce(lease_until > clock_timestamp(), false) AS lease_active FROM carrier_batch_results WHERE tenant_id = $1 AND export_item_id = $2', [world.a.id, item.exportItemId])).rows[0] as Row);

      seen.L1 = await reading('L1');
      mark('B started');
      const b = await track('B', () => t2.app.get(SubmitApprovedItem).execute(actor, { approvalItemId: item.id, shippingAccountId: account.id }));
      mark('B ended');
      seen.B = b;
      seen.L2 = await reading('L2');
      const b1 = await auditAfter(baseline.measured ? baseline.value : '0');
      const k1aP3Seq = b1.measured && b1.value.length > 0 ? String(b1.value.at(-1)!.seq) : baseline.measured ? baseline.value : '0';
      seen.B1 = { events: b1, k1aP3Seq };
      seen.simOrderAfterB = await simOrder();

      // K1a-P3: one reading, not retried: the same statement of A is still waiting on S.
      mark('K1a-P3 sent');
      const atP3 = (await backendActivity(admin, appA, aPid))[0];
      mark('K1a-P3 returned');
      const p3 = {
        aStillRunning: !aEnded,
        samePid: atP3 !== undefined && atP3.pid === aPid,
        sameXactStart: atP3 !== undefined && atP1 !== undefined && atP3.xact_start === atP1.xact_start,
        sameQueryStart: atP3 !== undefined && atP1 !== undefined && atP3.query_start === atP1.query_start,
        waitingOnLock: atP3?.wait_event_type === 'Lock',
        blockedByS: Array.isArray(atP3?.blocked_by) && (atP3.blocked_by as number[]).includes(sPid),
      };
      seen.K1aP3 = { activity: atP3, conditions: p3 };
      if (!Object.values(p3).every(Boolean)) throw new NotReached('NOT REACHED: K1a-P3 is not confirmed');

      // P4: S's ROLLBACK returned and A's call ended. A synchronisation point, not evidence of a commit.
      mark('S ROLLBACK issued');
      await S.rollbackAndClose();
      mark('S ROLLBACK returned');
      open = false;
      const aDone = await a;
      seen.P4 = { A: aDone };

      // Q-POOL once, then L3. Whether the reading counts as L3 is judged from Q-POOL and the sources above.
      mark('Q-POOL sent');
      seen.pool = { aPid, backends: await measure('Q-POOL', () => poolActivity(admin, appA)) };
      mark('Q-POOL returned');
      const l3 = await reading('L3');
      seen.L3 = l3;

      const simAfter = await simOrder();
      const succeeded = await succeededRows();
      const audit = await auditChain(admin, world.a.id);
      seen.B2 = await auditAfter(k1aP3Seq);
      seen.end = {
        simOrder: simAfter,
        sRows: await measure('Q-SIMS', () => read.count(admin, 'SELECT count(*) AS n FROM carrier_sim_orders WHERE tenant_id = $1 AND waybill = $2', [world.a.id, draftWaybill])),
        succeededRows: succeeded,
        audit,
        calls: { A: { ...simA.calls }, B: { ...simB.calls } },
      };
      report('K1a state-after', { result: l3.rows, ...(seen.end as Record<string, unknown>) });

      whenMeasured(audit, (x) => expect(x.ok).toBe(true));
      whenMeasured(simAfter, (x) => expect(x.n).toBe(1));
      whenMeasured(succeeded, (n) => expect(n).toBeLessThanOrEqual(1));
    } catch (e) {
      seen.stopped = failureOf(e);
      throw e;
    } finally {
      if (open) await S.rollbackAndClose().catch(() => undefined);
      reader.release();
      report('K1a', seen);
    }
  }, 120_000);
});
