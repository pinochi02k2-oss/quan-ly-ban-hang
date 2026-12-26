import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { insertCarrierRow } from './support/carrier-rows';
import { approvedScenario } from './support/flows';
import { adminPool, createHarness, type Harness } from './support/harness';
import { openShop } from './support/shop';

type Row = Record<string, unknown>;
const STATUSES = ['REQUESTED', 'APPROVED', 'REJECTED', 'WITHDRAWN', 'APPLIED', 'FAILED'] as const;
type Status = (typeof STATUSES)[number];
/** The columns that are written after a request was made, and no others. */
const LATER = [
  'status', 'before_enc', 'proposed_enc', 'redacted_at', 'decided_by', 'decided_at', 'decision_note', 'withdrawn_by', 'withdrawn_at', 'withdraw_reason',
  'applied_at', 'applied_content_version', 'cod_after', 'carrier_portal_outcome', 'carrier_portal_recorded_by', 'carrier_portal_recorded_at',
].sort();

/**
 * Step E1 of 11.E: what the database itself holds about a change request, past every use case (migration 0065; ADR-016 §3.3 point 6 and
 * §3.10, 11.E-B1, B8, B10, B11). Each test is one transaction that is taken back.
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
      expect(await t.refused('TRUNCATE order_change_requests CASCADE')).toMatch(/^42501 TRUNCATE is not allowed on append-only table/);
    });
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
      expect(await t.refused(...t.updating(id, { status: 'APPLIED', applied_at: new Date(), cod_after: '0', applied_content_version: 2 }))).toBe('23514 order_change_requests_applied');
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

  it('B-11 a buyer who was erased gets no request', async () => {
    await scratch(async (t) => {
      await t.run('UPDATE customers SET erased_at = now() WHERE id = (SELECT customer_id FROM orders WHERE id = $1)', [sent.order]);
      await t.by(x.a.staff);
      expect(await t.refused(...t.insertion('order_change_requests', change()))).toBe('23000 order_change_requests: the customer has been erased');
    });
  });

  it('B-10 an outcome of a change is about one of its parts, once it is applied; the money that goes with it is on the portal too', async () => {
    const rule = '23000 CHG: an outcome of a change is about one part that it changed, after it was applied';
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
      expect(await t.refused('TRUNCATE order_change_request_events')).toMatch(/append-only/);
    });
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

  it('B-10 an outcome of a cancellation is about the whole parcel, between its approval and its end', async () => {
    const rule = '23000 CHG: an outcome of a cancellation is about the whole parcel, between its approval and its end';
    const whole = { part: null, cod_on_portal: null };
    await scratch(async (t) => {
      const id = await t.ask(CANCELLATION);
      const refused = async (more: Row = {}) => {
        await t.by(x.a.staff);
        return t.refused(...t.insertion('order_change_request_events', { ...result(id), ...whole, ...more }));
      };
      expect(await refused()).toBe(rule);
      await t.go(id, 'APPROVED');
      expect(await refused({ part: 'GOODS', cod_on_portal: '1' })).toBe(rule);
      await t.by(x.a.staff);
      await t.record(id, { ...whole, outcome: 'FAILED', reason_code: 'MONEY_KEPT' });
      await t.record(id, { ...whole, seq: 2 });
      await t.go(id, 'APPLIED');
      expect(await refused({ seq: 3 })).toBe(rule);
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
