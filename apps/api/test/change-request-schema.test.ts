import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { SHIPMENT_STATUSES as PARCEL_STATES } from '../src/modules/shipping/domain/tracking';
import { insertCarrierRow } from './support/carrier-rows';
import { approvedScenario } from './support/flows';
import { adminPool, createHarness, type Harness } from './support/harness';
import { openShop } from './support/shop';
import { truncateAnswer } from './support/truncate';

type Row = Record<string, unknown>;
const STATUSES = ['REQUESTED', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'APPLIED', 'FAILED'] as const;
type Status = (typeof STATUSES)[number];
/** The columns that are written after a request was made, and no others. */
const LATER = [
  'status', 'before_enc', 'proposed_enc', 'redacted_at', 'decided_by', 'decided_at', 'decision_note', 'withdrawn_by', 'withdrawn_at', 'withdraw_reason',
  'applied_at', 'applied_content_version', 'cod_after', 'carrier_portal_outcome', 'carrier_portal_recorded_by', 'carrier_portal_recorded_at',
].sort();

/**
 * Steps E1 and E2 of 11.E: what the database itself holds about a change request, a cancellation and the parcel behind it, past every use
 * case (migrations 0065 and 0066; ADR-016 §3.3 point 6 and §3.10, 11.E-B1, B4, B6, B8, B10 to B13). Each test is one transaction that is
 * taken back.
 */
describe('change requests: the rules of the database', { timeout: 60_000 }, () => {
  let admin: pg.Pool;
  let h: Harness;
  let x: Awaited<ReturnType<typeof openShop>>;
  /** Two approved orders: the parcel of one is at the carrier, sending the other one failed. */
  let sent: { order: string; result: string; item: string };
  let failed: typeof sent;

  beforeAll(async () => {
    admin = adminPool();
    h = await createHarness();
    x = await openShop(h, admin, 'chsc');
    const s = await approvedScenario(h, admin, x.seller);
    const row = async (item: typeof s.paid, status: string, held = {}) => ({
      order: item.orderId,
      item: item.exportItemId,
      result: await insertCarrierRow(admin, { versionId: s.versionId, approvalItemId: item.id, staffId: x.a.staff.id, accountId: x.account.id }, status, held),
    });
    sent = await row(s.deposit, 'SUCCEEDED', { codAccepted: '300000', waybill: `GHN${randomUUID().slice(0, 8)}` });
    failed = await row(s.paid, 'FAILED_RETRYABLE');
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** Everything `work` does is taken back. `role`: with the rights of the application instead of those of the superuser. */
  const scratch = async (work: (t: Scratch) => Promise<void>, role?: 'lsc_app') => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true)", [x.a.id]);
      if (role) await c.query(`SET LOCAL ROLE ${role}`);
      await work(new Scratch(c));
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
  };
  class Scratch {
    constructor(private readonly c: pg.PoolClient) {}
    async run(sql: string, params: unknown[] = []): Promise<Row[]> {
      return (await this.c.query<Row>(sql, params)).rows;
    }
    /** From here on this person acts. */
    async by(user: { id: string }) {
      await this.run("SELECT set_config('app.user_id', $1, true)", [user.id]);
    }
    /** The rule that stops a statement: the constraint, or the message of the trigger. The transaction goes on. */
    async refused(sql: string, params: unknown[] = []): Promise<string> {
      await this.run('SAVEPOINT s');
      try {
        await this.run(sql, params);
      } catch (err) {
        const e = err as { code: string; constraint?: string; message: string };
        await this.run('ROLLBACK TO s');
        return `${e.code} ${e.constraint ?? e.message}`;
      }
      return 'not refused';
    }
    insertion(table: string, row: Row): [string, unknown[]] {
      const cols = Object.keys(row);
      return [`INSERT INTO ${table} (${cols.join(', ')}) VALUES (${cols.map((_c, n) => `$${n + 1}`).join(', ')}) RETURNING id`, Object.values(row)];
    }
    updating(id: string, row: Row): [string, unknown[]] {
      return [`UPDATE order_change_requests SET ${Object.keys(row).map((c, n) => `${c} = $${n + 2}`).join(', ')} WHERE id = $1`, [id, ...Object.values(row)]];
    }
    /** Staff ask. */
    async ask(more: Row = {}): Promise<string> {
      await this.by(x.a.staff);
      return String((await this.run(...this.insertion('order_change_requests', { ...change(), ...more })))[0]!.id);
    }
    /** The columns of a step, by the person who takes it: staff take their request back, the admin decides. */
    async step(status: Status, kind = 'CHANGE'): Promise<Row> {
      await this.by(status === 'WITHDRAWN' ? x.a.staff : x.a.admin);
      const more: Record<Status, Row> = {
        REQUESTED: {},
        APPROVED: { decided_by: x.a.admin.id, decided_at: new Date() },
        REJECTED: { decided_by: x.a.admin.id, decided_at: new Date(), decision_note: 'khách không trả lời' },
        WITHDRAWN: { withdrawn_by: x.a.staff.id, withdrawn_at: new Date(), withdraw_reason: 'nhập nhầm' },
        APPLIED: { applied_at: new Date(), ...(kind === 'CHANGE' ? { applied_content_version: 2, cod_after: '250000' } : {}) },
        FAILED: {},
      };
      return { status, ...more[status] };
    }
    async go(id: string, ...steps: Status[]) {
      for (const s of steps) await this.run(...this.updating(id, await this.step(s, String((await this.run('SELECT kind FROM order_change_requests WHERE id = $1', [id]))[0]!.kind))));
    }
    async record(request: string, more: Row = {}): Promise<string> {
      return String((await this.run(...this.insertion('order_change_request_events', { ...result(request), ...more })))[0]!.id);
    }
    /** The shipment of an order. `tracked`: LSC asks the carrier about it. */
    async parcel(of = sent, tracked = true): Promise<string> {
      const r = await this.run(
        `INSERT INTO shipments (tenant_id, result_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated)
         SELECT tenant_id, id, version_id, export_item_id, order_id, CASE WHEN $2 THEN shipping_account_id END, carrier_code, 'GHN-' || left(id::text, 8), cod_sent, is_simulated FROM carrier_batch_results WHERE id = $1 RETURNING id`,
        [of.result, tracked],
      );
      return String(r[0]!.id);
    }
    /** A second shipment of the order that was sent, as after a late waybill that was kept. Its origin does not matter here. */
    async secondParcel(): Promise<string> {
      await this.run('SET LOCAL session_replication_role = replica');
      const r = await this.run(
        `INSERT INTO shipments (tenant_id, result_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated)
         SELECT tenant_id, gen_random_uuid(), version_id, export_item_id, order_id, shipping_account_id, carrier_code, 'GHN-2', cod_sent, is_simulated FROM carrier_batch_results WHERE id = $1 RETURNING id`,
        [sent.result],
      );
      await this.run('SET LOCAL session_replication_role = origin');
      return String(r[0]!.id);
    }
    /** One more event of a shipment. */
    async event(shipment: string, status: string, more: Row = {}): Promise<string> {
      const row = { tenant_id: x.a.id, shipment_id: shipment, source: 'POLL', carrier_event_id: randomUUID(), carrier_status_raw: status, normalized_status: status, occurred_at: new Date(), outcome: 'APPLIED', ...more };
      return String((await this.run(...this.insertion('shipment_events', row)))[0]!.id);
    }
    async file(): Promise<string> {
      const key = `t/${x.a.id}/change-requests/${randomUUID()}.pdf`;
      await this.run("INSERT INTO stored_files (tenant_id, storage_key, content, sha256, byte_size) VALUES ($1, $2, '%PDF', repeat('a', 64), 4)", [x.a.id, key]);
      return key;
    }
    cancelOrder(order = sent.order) {
      return this.run("UPDATE orders SET status = 'CANCELLED', cancelled_at = now(), version = version + 1 WHERE id = $1", [order]);
    }
  }
  const PATH: Record<Status, Status[]> = { REQUESTED: [], APPROVED: ['APPROVED'], REJECTED: ['REJECTED'], WITHDRAWN: ['WITHDRAWN'], APPLIED: ['APPROVED', 'APPLIED'], FAILED: ['APPROVED', 'FAILED'] };

  const change = (): Row => ({
    tenant_id: x.a.id,
    order_id: sent.order,
    kind: 'CHANGE',
    order_version: 3,
    export_item_id: sent.item,
    item_hash: 'a'.repeat(64),
    carrier_result_id: sent.result,
    carrier_code: 'GHN',
    waybill: 'GHN1',
    cod_sent: '300000',
    parcel_state: 'CREATED',
    parcel_tracked: true,
    parts: ['GOODS', 'MONEY'],
    undo_parts: ['NOTES'],
    before: '{}',
    before_enc: 'v1.i.t.c',
    proposed: '{}',
    proposed_enc: 'v1.i.t.c',
    reason: 'khách bớt một cái',
    requested_by: x.a.staff.id,
  });
  const CANCELLATION = { kind: 'CANCEL_AFTER_SUBMISSION', parts: [], undo_parts: [], before: null, before_enc: null, proposed: null, proposed_enc: null };
  /** An outcome of the part "goods" of a request about the parcel that was sent. */
  const result = (request: string): Row => ({ tenant_id: x.a.id, request_id: request, seq: 1, order_id: sent.order, carrier_result_id: sent.result, part: 'GOODS', outcome: 'SUCCEEDED', cod_on_portal: '250000', recorded_by: x.a.staff.id });

  it('a request begins as REQUESTED, made by the person who acts, about one parcel of its own order', async () => {
    await scratch(async (t) => {
      await t.by(x.a.staff);
      const refused = (more: Row) => t.refused(...t.insertion('order_change_requests', { ...change(), ...more }));
      expect(await refused({ requested_by: x.a.admin.id })).toMatch(/^23000 CHG: a request is made by the acting user/);
      for (const more of [{ status: 'APPROVED' }, { status: 'APPLIED' }, { redacted_at: new Date() }, { carrier_portal_outcome: 'SUCCEEDED', carrier_portal_recorded_at: new Date() }])
        expect(await refused(more), Object.keys(more)[0]).toMatch(/^23000 CHG: a request begins as REQUESTED/);
      expect(await refused({ carrier_result_id: null })).toBe('23514 order_change_requests_one_parcel');
      expect(await refused({ carrier_result_id: failed.result })).toMatch(/^23503 .*carrier_result_id/);
      expect(await refused({ export_item_id: failed.item })).toMatch(/^23503 .*export_item_id/);
      expect(await refused({ carrier_result_id: null, adoption_id: randomUUID() })).toMatch(/^23503 .*adoption_id/);
      expect(await refused({ waybill: null })).toBe('23514 order_change_requests_waybill');
      expect(await refused({ parcel_state: 'SENDING_FAILED' })).toBe('23514 order_change_requests_waybill');
      expect(await refused({ reason: '  ' })).toBe('23514 order_change_requests_reason_check');
      await t.ask();
    });
  });

  it('a change has parts, each either changed or undone, and both of its contents; a cancellation has none of this', async () => {
    await scratch(async (t) => {
      await t.by(x.a.staff);
      const refused = (more: Row) => t.refused(...t.insertion('order_change_requests', { ...change(), ...more }));
      for (const more of [{ parts: [], undo_parts: [] }, { parts: ['GOODS'], undo_parts: ['GOODS'] }, { parts: ['PRICE'] }, { ...CANCELLATION, parts: ['GOODS'] }]) expect(await refused(more), JSON.stringify(more)).toBe('23514 order_change_requests_parts');
      for (const [column, value] of Object.entries({ before: '{}', before_enc: 'v1.i.t.c', proposed: '{}', proposed_enc: 'v1.i.t.c' })) {
        expect(await refused({ [column]: null }), column).toBe('23514 order_change_requests_content');
        expect(await refused({ ...CANCELLATION, [column]: value }), column).toBe('23514 order_change_requests_content');
      }
      expect(await refused({ before_enc: 'Chị Mai, 5 Hàng Bài' })).toBe('23514 order_change_requests_before_enc_check');
      expect(await refused({ proposed_enc: 'Chị Mai, 5 Hàng Bài' })).toBe('23514 order_change_requests_proposed_enc_check');
      await t.ask(CANCELLATION);
    });
  });

  it('what a request asks for never changes; the application has no right to write these columns, and none to delete', async () => {
    const columns = (await admin.query<{ name: string; type: string }>("SELECT column_name AS name, data_type AS type FROM information_schema.columns WHERE table_name = 'order_change_requests' ORDER BY column_name")).rows;
    const facts = columns.filter((c) => !LATER.includes(c.name));
    expect(facts.length).toBe(columns.length - LATER.length);
    const other: Record<string, string> = {
      uuid: 'gen_random_uuid()',
      text: "'other'",
      integer: '99',
      numeric: '99',
      boolean: 'NOT coalesce(no_pickup_stated, false)',
      jsonb: `'{"other": true}'`,
      ARRAY: "ARRAY['ADDRESS']",
      'timestamp with time zone': "now() + interval '1 day'",
    };
    const all = (c: (typeof columns)[number]) => `UPDATE order_change_requests SET ${c.name} = ${c.name === 'parcel_tracked' ? 'false' : other[c.type]!}`;
    await scratch(async (t) => {
      await t.ask();
      for (const c of facts) expect(await t.refused(all(c)), c.name).toBe('23000 CHG: what a request asks for never changes');
      expect(await t.refused('DELETE FROM order_change_requests')).toBe('42501 DELETE is not allowed on append-only table order_change_requests');
    });
    expect(await truncateAnswer(admin, 'order_change_requests CASCADE')).toMatch(/^42501 TRUNCATE is not allowed on append-only table/);
    await scratch(async (t) => {
      await t.ask();
      const noRight = /^42501 permission denied for table order_change_request/;
      for (const c of facts) expect(await t.refused(all(c)), c.name).toMatch(noRight);
      expect(await t.refused('DELETE FROM order_change_requests')).toMatch(noRight);
      expect(await t.refused('UPDATE order_change_request_events SET note = note')).toMatch(noRight);
      expect(await t.refused('DELETE FROM order_change_request_events')).toMatch(noRight);
    }, 'lsc_app');
    const may = await admin.query<{ name: string }>("SELECT column_name AS name FROM information_schema.column_privileges WHERE table_name = 'order_change_requests' AND grantee = 'lsc_app' AND privilege_type = 'UPDATE' ORDER BY column_name");
    expect(may.rows.map((r) => r.name)).toEqual(LATER);
  });

  it('B-1 it goes from one status to another in five ways, and is finished after that', async () => {
    const ways: string[] = [];
    for (const from of STATUSES)
      await scratch(async (t) => {
        const id = await t.ask();
        await t.go(id, ...PATH[from]);
        for (const to of STATUSES.filter((s) => s !== from)) {
          const r = await t.refused(...t.updating(id, await t.step(to)));
          if (r === 'not refused') {
            ways.push(`${from} > ${to}`);
            await t.run('ROLLBACK TO s');
          } else expect(r).toBe(`23000 CHG: a request does not go from ${from} to ${to}`);
        }
      });
    expect(ways.sort()).toEqual(['APPROVED > APPLIED', 'APPROVED > FAILED', 'REQUESTED > APPROVED', 'REQUESTED > REJECTED', 'REQUESTED > WITHDRAWN']);
  });

  it('CHG-02 nobody decides about their own request; who decides or withdraws is the person who acts, with a reason', async () => {
    await scratch(async (t) => {
      const id = await t.ask();
      const as = async (who: { id: string }, row: Row) => {
        await t.by(who);
        return t.refused(...t.updating(id, row));
      };
      const [approve, reject, withdraw] = [await t.step('APPROVED'), await t.step('REJECTED'), await t.step('WITHDRAWN')];
      for (const s of [approve, reject]) {
        expect(await as(x.a.staff, { ...s, decided_by: x.a.staff.id })).toBe('23514 order_change_requests_two_people');
        expect(await as(x.a.staff, s)).toMatch(/^23000 CHG: a request is decided or withdrawn by the acting user/);
        expect(await as(x.a.admin, { ...s, decided_at: null })).toBe('23514 order_change_requests_decided');
      }
      expect(await as(x.a.admin, { ...reject, decision_note: null })).toBe('23514 order_change_requests_decided');
      expect(await as(x.a.admin, { ...reject, decision_note: ' ' })).toBe('23514 order_change_requests_decision_note_check');
      expect(await as(x.a.admin, withdraw)).toMatch(/^23000 CHG: a request is decided or withdrawn by the acting user/);
      expect(await as(x.a.staff, { ...withdraw, withdraw_reason: null })).toBe('23514 order_change_requests_withdrawn');
      expect(await as(x.a.admin, { ...approve, withdrawn_by: x.a.admin.id, withdrawn_at: new Date(), withdraw_reason: 'x' })).toBe('23514 order_change_requests_withdrawn');
      expect(await as(x.a.admin, { decided_by: x.a.admin.id, decided_at: new Date() })).toBe('23000 CHG: a decision never changes');
    });
  });

  it('a decision is written once, and so is what it led to', async () => {
    await scratch(async (t) => {
      const id = await t.ask();
      await t.go(id, 'APPROVED');
      const refused = (row: Row) => t.refused(...t.updating(id, row));
      const applied = await t.step('APPLIED');
      expect(await refused({ ...applied, decision_note: 'thêm sau' })).toBe('23000 CHG: a decision never changes');
      expect(await refused({ ...applied, cod_after: null })).toBe('23514 order_change_requests_applied');
      expect(await refused({ ...applied, applied_content_version: null })).toBe('23514 order_change_requests_applied');
      expect(await refused({ ...applied, status: 'FAILED' })).toBe('23514 order_change_requests_applied');
      await t.go(id, 'APPLIED');
      for (const row of [{ cod_after: '1' }, { applied_content_version: 9 }, { applied_at: new Date(0) }]) expect(await refused(row), Object.keys(row)[0]).toBe('23000 CHG: what an approval led to never changes');
      for (const row of [{ decision_note: 'thêm sau' }, { decided_at: new Date(0) }, { decided_by: x.a.owner.id }]) expect(await refused(row), Object.keys(row)[0]).toBe('23000 CHG: a decision never changes');
    });
    await scratch(async (t) => {
      const id = await t.ask(CANCELLATION);
      await t.go(id, 'APPROVED');
      const applied = await t.step('APPLIED', 'CANCEL_AFTER_SUBMISSION');
      expect(await t.refused(...t.updating(id, applied))).toBe('23000 CHG: a cancellation is applied when its order is cancelled');
      await t.cancelOrder(failed.order);
      expect(await t.refused(...t.updating(id, applied))).toBe('23000 CHG: a cancellation is applied when its order is cancelled');
      await t.cancelOrder();
      expect(await t.refused(...t.updating(id, { ...applied, cod_after: '0', applied_content_version: 2 }))).toBe('23514 order_change_requests_applied');
      await t.go(id, 'APPLIED');
    });
  });

  it('B-1 one open request for each order, of whatever kind, until it is finished', async () => {
    for (const open of [[], ['APPROVED']] as Status[][])
      await scratch(async (t) => {
        await t.go(await t.ask(), ...open);
        await t.by(x.a.staff);
        for (const more of [{}, CANCELLATION]) expect(await t.refused(...t.insertion('order_change_requests', { ...change(), ...more }))).toBe('23505 order_change_requests_one_open');
      });
    await scratch(async (t) => {
      for (const s of ['REJECTED', 'WITHDRAWN', 'APPLIED', 'FAILED'] as const) await t.go(await t.ask(), ...PATH[s]);
      await t.ask();
    });
  });

  it('B-11 the sealed texts change only when the key does, and go when the buyer is erased, for good', async () => {
    const rule = /^23000 CHG: the sealed texts of a request change only by a key rotation or an erasure/;
    await scratch(async (t) => {
      const id = await t.ask();
      const refused = (row: Row) => t.refused(...t.updating(id, row));
      for (const c of ['before_enc', 'proposed_enc']) {
        expect(await refused({ [c]: 'v1.i.t.other' }), c).toMatch(rule);
        expect(await refused({ [c]: null }), c).toMatch(rule);
        await t.run(...t.updating(id, { [c]: 'v2.k1.i.t.c' }));
        expect(await refused({ [c]: 'v2.k1.i.t.other' }), c).toMatch(rule);
        expect(await refused({ [c]: 'v1.i.t.c' }), c).toMatch(rule);
        await t.run(...t.updating(id, { [c]: 'v2.k2.i.t.c' }));
      }
      const erased = { redacted_at: new Date(), before_enc: null, proposed_enc: null };
      expect(await refused(erased)).toBe('23514 order_change_requests_redacted');
      await t.go(id, 'WITHDRAWN');
      expect(await refused({ redacted_at: new Date() })).toBe('23514 order_change_requests_content');
      await t.run(...t.updating(id, erased));
      expect(await refused({ redacted_at: null, before_enc: 'v2.k3.i.t.c', proposed_enc: 'v2.k3.i.t.c' })).toMatch(/^23000 CHG: an erased request stays erased/);
      expect(await refused({ before_enc: 'v2.k3.i.t.c' })).toBe('23514 order_change_requests_content');
    });
  });

  it('B-11 a buyer who was erased gets no change. Their order can still be cancelled: a cancellation holds no personal data (B-12)', async () => {
    await scratch(async (t) => {
      await t.run('UPDATE customers SET erased_at = now() WHERE id = (SELECT customer_id FROM orders WHERE id = $1)', [sent.order]);
      await t.by(x.a.staff);
      expect(await t.refused(...t.insertion('order_change_requests', change()))).toBe('23000 order_change_requests: the customer has been erased');
      await t.ask(CANCELLATION);
    });
  });

  it('B-10 an outcome of a change is about one of its parts, once it is applied; the money that goes with it is on the portal too', async () => {
    const rule = '23000 CHG: an outcome of a change is about one part that it changed, after it was applied, and a person records it';
    await scratch(async (t) => {
      const id = await t.ask();
      const refused = async (more: Row = {}) => {
        await t.by(x.a.staff);
        return t.refused(...t.insertion('order_change_request_events', { ...result(id), ...more }));
      };
      expect(await refused()).toBe(rule);
      await t.go(id, 'APPROVED');
      expect(await refused()).toBe(rule);
      await t.go(id, 'APPLIED');
      const notDone = { outcome: 'FAILED', cod_on_portal: null };
      for (const more of [{ part: null }, { part: 'ADDRESS' }, { part: 'NOTES' }, { ...notDone, reason_code: 'MONEY_KEPT' }]) expect(await refused(more), JSON.stringify(more)).toBe(rule);
      expect(await refused({ recorded_by: null, shipment_event_id: await t.event(await t.parcel(), 'PICKED_UP') })).toBe(rule);
      expect(await refused({ parcel_end: 'CANCELLED' })).toBe('23514 order_change_request_events_parcel_end');
      expect(await refused({ recorded_by: x.a.admin.id })).toBe('23000 CHG: an outcome is recorded by the acting user');
      for (const more of [{ cod_on_portal: null }, { ...notDone }, { ...notDone, outcome: 'UNKNOWN', reason_code: 'REFUSED' }, { reason_code: 'REFUSED' }, { ...notDone, reason_code: 'REFUSED', cod_on_portal: '1' }, { recorded_by: null }, { carrier_result_id: null }, { evidence_sha256: 'a'.repeat(64) }])
        expect(await refused(more), JSON.stringify(more)).toMatch(/^23514 order_change_request_events_check/);
      expect(await refused({ carrier_result_id: failed.result })).toMatch(/^23503/);

      await t.record(id);
      expect(await refused()).toMatch(/^23505 order_change_request_events_tenant_id_request_id_seq_key/);
      await t.record(id, { seq: 2, part: 'MONEY', ...notDone, reason_code: 'REFUSED' });
      await t.record(id, { seq: 3, part: 'MONEY', ...notDone, outcome: 'UNKNOWN' });
      expect(await t.refused("UPDATE order_change_request_events SET note = 'khác'")).toMatch(/append-only/);
      expect(await t.refused('DELETE FROM order_change_request_events')).toMatch(/append-only/);
    });
    expect(await truncateAnswer(admin, 'order_change_request_events')).toMatch(/append-only/);
  });

  it('B-10 the outcome that a request shows is the one that was recorded last', async () => {
    await scratch(async (t) => {
      const id = await t.ask();
      await t.go(id, 'APPROVED', 'APPLIED');
      await t.by(x.a.staff);
      const rule = '23000 CHG: the outcome of a request is the one that was recorded last';
      const shown = (seq: number, more = '') =>
        `UPDATE order_change_requests q SET carrier_portal_outcome = e.outcome, carrier_portal_recorded_by = e.recorded_by, carrier_portal_recorded_at = e.created_at${more} FROM order_change_request_events e WHERE e.request_id = q.id AND q.id = $1 AND e.seq = ${seq}`;
      expect(await t.refused(...t.updating(id, { carrier_portal_outcome: 'SUCCEEDED', carrier_portal_recorded_by: x.a.staff.id, carrier_portal_recorded_at: new Date() }))).toBe(rule);
      await t.record(id);
      await t.run(shown(1), [id]);
      await t.record(id, { seq: 2, outcome: 'FAILED', reason_code: 'REFUSED', cod_on_portal: null });
      await t.run(shown(2), [id]);
      expect(await t.refused(shown(1), [id])).toBe(rule);
      expect(await t.refused(...t.updating(id, { carrier_portal_outcome: 'SUCCEEDED' }))).toBe(rule);
      expect(await t.refused(...t.updating(id, { carrier_portal_outcome: null, carrier_portal_recorded_by: null, carrier_portal_recorded_at: null }))).toBe(rule);
      expect((await t.run('SELECT carrier_portal_outcome AS o FROM order_change_requests WHERE id = $1', [id]))[0]).toEqual({ o: 'FAILED' });
    });
  });

  /** Outcomes of an approved cancellation. */
  const cancellation = async (t: Scratch) => {
    const id = await t.ask(CANCELLATION);
    await t.go(id, 'APPROVED');
    await t.by(x.a.staff);
    const whole = { part: null, cod_on_portal: null };
    const file = { evidence_storage_key: await t.file(), evidence_sha256: 'a'.repeat(64) };
    return {
      id,
      whole,
      /** What a person records about the end of the parcel. */
      ended: { ...whole, ...file, parcel_end: 'CANCELLED' },
      file,
      refused: async (more: Row = {}) => {
        await t.by(x.a.staff);
        return t.refused(...t.insertion('order_change_request_events', { ...result(id), ...whole, ...more }));
      },
    };
  };

  it('B-10 an outcome of a cancellation is about the whole parcel, between its approval and its end', async () => {
    const rule = '23000 CHG: an outcome of a cancellation is about the whole parcel, between its approval and its end';
    await scratch(async (t) => {
      const id = await t.ask(CANCELLATION);
      expect(await t.refused(...t.insertion('order_change_request_events', { ...result(id), part: null, cod_on_portal: null, parcel_end: 'CANCELLED' }))).toBe(rule);
    });
    await scratch(async (t) => {
      const { id, whole, ended, refused } = await cancellation(t);
      expect(await refused({ part: 'GOODS', cod_on_portal: '1' })).toBe(rule);
      await t.record(id, { ...ended, outcome: 'FAILED', reason_code: 'MONEY_KEPT', parcel_end: null });
      await t.record(id, { ...ended, seq: 2 });
      await t.record(id, { ...whole, seq: 3, outcome: 'UNKNOWN' });
      await t.cancelOrder();
      await t.go(id, 'APPLIED');
      expect(await refused({ ...ended, seq: 4 })).toBe(rule);
    });
  });

  it('B-10 a cancellation that was carried out says how the parcel ended; what a person says about an end or a pickup stands on a file', async () => {
    await scratch(async (t) => {
      const { id, whole, ended, file, refused } = await cancellation(t);
      const [end, evidence] = ['23514 order_change_request_events_parcel_end', '23514 order_change_request_events_evidence'];
      const failed = { outcome: 'FAILED', reason_code: 'REFUSED' };
      expect(await refused({ ...ended, parcel_end: null })).toBe(end);
      expect(await refused({ ...ended, ...failed })).toBe(end);
      expect(await refused({ ...ended, parcel_end: 'DELIVERED' })).toBe('23514 order_change_request_events_parcel_end_check');
      expect(await refused({ parcel_end: 'CANCELLED' })).toBe(evidence);
      expect(await refused({ parcel_end: 'RETURNED' })).toBe(evidence);
      expect(await refused({ ...failed, reason_code: 'AFTER_PICKUP' })).toBe(evidence);
      let seq = 1;
      for (const more of [{ outcome: 'UNKNOWN' }, ...['REFUSED', 'NOT_SUPPORTED', 'NOT_CARRIED_OUT', 'MONEY_KEPT'].map((reason_code) => ({ ...failed, reason_code })), { ...failed, ...file, reason_code: 'AFTER_PICKUP' }, { ...ended }, { ...ended, parcel_end: 'RETURNED' }])
        await t.record(id, { ...whole, ...more, seq: seq++ });
    });
  });

  it('B-13 an outcome that the carrier reported names its own event about this parcel, in which it says so', async () => {
    const rule = '23000 CHG: an outcome names an event in which the carrier reported it for this parcel';
    await scratch(async (t) => {
      const { id, whole, refused } = await cancellation(t);
      const parcel = await t.parcel();
      const other = await t.parcel(failed);
      const by = (event: string, more: Row = {}) => ({ ...whole, recorded_by: null, shipment_event_id: event, parcel_end: 'CANCELLED', ...more });
      const pickedUp = { outcome: 'FAILED', reason_code: 'AFTER_PICKUP', parcel_end: null };

      for (const wrong of [other, await t.secondParcel()]) expect(await refused(by(await t.event(wrong, 'CANCELLED')))).toBe(rule);
      expect(await refused(by(await t.event(parcel, 'CANCELLED', { source: 'MANUAL' })))).toBe(rule);
      for (const outcome of ['OUT_OF_ORDER', 'INVALID_TRANSITION']) expect(await refused(by(await t.event(parcel, 'CANCELLED', { outcome }))), outcome).toBe(rule);
      const cancelled = await t.event(parcel, 'CANCELLED');
      expect(await refused(by(cancelled, { parcel_end: 'RETURNED' }))).toBe(rule);
      expect(await refused(by(cancelled, pickedUp))).toBe(rule);
      expect(await refused(by(cancelled, { recorded_by: x.a.staff.id }))).toMatch(/^23514 order_change_request_events_check/);
      for (const more of [{ outcome: 'UNKNOWN' }, ...['REFUSED', 'NOT_SUPPORTED', 'NOT_CARRIED_OUT', 'MONEY_KEPT'].map((reason_code) => ({ outcome: 'FAILED', reason_code }))])
        for (const event of [cancelled, await t.event(parcel, 'PICKED_UP')]) expect(await refused(by(event, { parcel_end: null, ...more })), JSON.stringify(more)).toBe(rule);
      expect(await refused(by(await t.event(parcel, 'UNKNOWN', { normalized_status: null, outcome: 'UNKNOWN_STATUS' }), pickedUp))).toBe(rule);
      let seq = 1;
      for (const status of PARCEL_STATES) {
        const event = await t.event(parcel, status);
        if (['CREATED', 'PICKUP_PENDING', 'CANCELLED'].includes(status)) expect(await refused(by(event, pickedUp)), status).toBe(rule);
        else await t.record(id, { ...by(event, pickedUp), seq: seq++ });
        if (!['CANCELLED', 'RETURNED'].includes(status)) expect(await refused(by(event)), status).toBe(rule);
      }
      await t.record(id, { ...by(cancelled), seq: seq++ });
      await t.record(id, { ...by(await t.event(parcel, 'CANCELLED', { source: 'WEBHOOK', outcome: 'NO_CHANGE' })), seq: seq++ });
      await t.record(id, { ...by(await t.event(parcel, 'RETURNED'), { parcel_end: 'RETURNED' }), seq: seq++ });
    });
  });

  it('B-4 only a parcel whose end the carrier has not confirmed leaves CANCELLED, for a state from the pickup on; B-6 only one without tracking comes back by hand', async () => {
    const mark = '23000 shipments: an unconfirmed end is marked together with the end, once';
    const set = (id: string, status: string, unconfirmed: string | null): [string, unknown[]] => ['UPDATE shipments SET status = $2, end_unconfirmed_since = $3 WHERE id = $1', [id, status, unconfirmed]];
    const now = '2026-12-26T10:00:00Z';
    for (const [tracked, by] of [[true, undefined], [true, now], [false, now]] as const)
      await scratch(async (t) => {
        const id = await t.parcel(sent, tracked);
        await t.run(...set(id, 'CANCELLED', by ?? null));
        const left: string[] = [];
        for (const status of PARCEL_STATES.filter((s) => s !== 'CANCELLED')) {
          const r = await t.refused(...set(id, status, null));
          if (r === 'not refused') {
            left.push(status);
            await t.run('ROLLBACK TO s');
          } else expect(r).toBe(`23000 shipments: transition CANCELLED -> ${status} is not allowed`);
        }
        expect(left).toEqual(by ? ['PICKED_UP', 'IN_TRANSIT', 'AT_DELIVERY_HUB', 'OUT_FOR_DELIVERY', 'DELIVERED', 'DELIVERY_FAILED', 'RETURNING', 'RETURNED'] : []);
        expect(await t.refused(...set(id, 'CANCELLED', '2026-12-26T11:00:00Z'))).toBe(mark);
        if (!by) return;
        for (const status of ['PICKED_UP', 'RETURNED']) expect(await t.refused(...set(id, status, by)), status).toBe(mark);
        await t.run(...set(id, 'CANCELLED', null));
        expect(await t.refused(...set(id, 'PICKED_UP', null))).toBe('23000 shipments: transition CANCELLED -> PICKED_UP is not allowed');
      });
    await scratch(async (t) => {
      const [tracked, untracked] = [await t.parcel(), await t.parcel(failed, false)];
      for (const id of [tracked, untracked]) {
        expect(await t.refused(...set(id, 'CREATED', now))).toBe(mark);
        expect(await t.refused(...set(id, 'PICKED_UP', now))).toBe('23514 shipments_end_unconfirmed');
        expect(await t.refused(...set(id, 'RETURNED', null))).toBe('23000 shipments: transition CREATED -> RETURNED is not allowed');
      }
      expect(await t.refused(...set(tracked, 'RETURNED', now))).toBe('23514 shipments_end_unconfirmed');
      await t.run(...set(untracked, 'RETURNED', now));
      for (const status of ['PICKED_UP', 'CANCELLED']) expect(await t.refused(...set(untracked, status, null)), status).toBe(`23000 shipments: transition RETURNED -> ${status} is not allowed`);
      await t.run(...set(tracked, 'PICKUP_PENDING', null));
      expect(await t.refused(...set(tracked, 'RETURNED', now))).toBe('23000 shipments: transition PICKUP_PENDING -> RETURNED is not allowed');
      await t.run(...set(tracked, 'CANCELLED', now));
    });
  });

  it('B-8 no carrier row begins or starts again while a request of its order is open; a row that is there can still end', async () => {
    const rule = '23000 B-8: no carrier row is created or restarted while a change request of the order is open';
    const about = { order_id: failed.order, export_item_id: failed.item, carrier_result_id: failed.result, waybill: null, parcel_state: 'SENDING_FAILED' };
    const restart = "UPDATE carrier_batch_results SET status = 'REQUESTING' WHERE id = $1";
    const again = `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
      SELECT tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code || 'x', 'REQUESTING', cod_sent, is_simulated FROM carrier_batch_results WHERE id = $1`;
    for (const kind of [{}, CANCELLATION])
      for (const open of [[], ['APPROVED']] as Status[][])
        await scratch(async (t) => {
          const id = await t.ask({ ...kind, ...about });
          await t.go(id, ...open);
          expect(await t.refused(restart, [failed.result])).toBe(rule);
          expect(await t.refused(again, [failed.result])).toBe(rule);
          await t.run('SAVEPOINT ended');
          await t.run("UPDATE carrier_batch_results SET status = 'FAILED_FINAL' WHERE id = $1", [failed.result]);
          await t.run('ROLLBACK TO ended');
          await t.go(id, open.length ? 'FAILED' : 'WITHDRAWN');
          await t.run(restart, [failed.result]);
        });
    // The request of one order says nothing about another one.
    await scratch(async (t) => {
      await t.ask();
      await t.run(restart, [failed.result]);
    });
  });
});
