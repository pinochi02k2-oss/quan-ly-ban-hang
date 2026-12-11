import { randomInt } from 'node:crypto';
import { z } from 'zod';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { CarrierAdapter, type CarrierContext, type RawTrackingEvent, type SimFaultKind } from '../application/ports';
import { baseDraftIssues, draftHash, type CarrierCapabilities, type CarrierCode, type CarrierCreateResult, type CarrierLookupResult, type CarrierOrderDraft, type DraftIssue } from '../domain/carrier';

/** The simulator's own limit, not a carrier rule (no carrier rule is claimed before 8.7). */
const SIM_COD_MAX = 100_000_000n;

/**
 * A carrier simulator (ADR-010) that behaves like a carrier *without* an idempotency key: a second
 * create with the same client order code is REJECTED as a duplicate, so our side must look the order
 * up instead of resending (SHP-01). Its "remote" state lives in `carrier_sim_orders`; scripted faults
 * in `carrier_sim_faults` make timeouts, 5xx, malformed answers and COD mismatches reproducible.
 * Never bound in production (SIM-01), and the database refuses its rows there (SIM-02).
 */
export class SimulatedCarrier extends CarrierAdapter {
  readonly simulated = true;
  // absenceProof: the simulator's "no such order" is exact and immediate (11.B.8 Q2; never bound in production, SIM-01).
  readonly capabilities: CarrierCapabilities = { idempotencyKey: false, lookupByClientCode: true, cancel: false, label: false, webhook: true, codReadback: true, followUp: true, absenceProof: { visibilityDelayMs: 0 }, preSendErrors: [] };
  /** Calls received (tests assert "zero carrier calls" with these, like a spy). */
  readonly calls = { create: 0, lookup: 0 };
  /** Follow-up requests received (9.5); nothing leaves the process. */
  readonly followUps: { tenantId: string; waybill: string; message: string }[] = [];
  readonly statusProfile = 'SIM';

  constructor(
    readonly carrier: CarrierCode,
    private readonly tx: TransactionRunner,
  ) {
    super();
  }

  validate(draft: CarrierOrderDraft): DraftIssue[] {
    return baseDraftIssues(draft, SIM_COD_MAX);
  }

  async createOrder(ctx: CarrierContext, draft: CarrierOrderDraft): Promise<CarrierCreateResult> {
    this.assertOwn(ctx);
    this.calls.create++;
    return this.tx.inTenant({ tenantId: ctx.tenantId }, async (t) => {
      const fault = await this.nextFault(t, ctx, false);
      if (fault === 'TIMEOUT_BEFORE_CREATE') return { kind: 'UNKNOWN', reason: 'TIMEOUT' };
      if (fault === 'HTTP_5XX') return { kind: 'FAILED', code: 'HTTP_503', retryable: true };
      if (fault === 'REJECT') return { kind: 'REJECTED', code: 'SIM_REJECTED', message: 'rejected by the simulator (scripted)' };
      const issues = this.validate(draft);
      if (issues.length > 0) return { kind: 'REJECTED', code: 'VALIDATION', message: issues.map((i) => `${i.field}:${i.code}`).join(', ') };
      const existing = await this.find(t, ctx, draft.clientOrderCode);
      if (existing) return { kind: 'REJECTED', code: 'DUPLICATE_CLIENT_ORDER_CODE', message: `already created as ${existing.waybill}` };
      const cod = fault === 'COD_MISMATCH' ? (BigInt(draft.codAmount) + 1000n).toString() : draft.codAmount;
      const waybill = `SIM${this.carrier}${String(randomInt(0, 10 ** 10)).padStart(10, '0')}`;
      await execute(t, 'INSERT INTO carrier_sim_orders (tenant_id, shipping_account_id, client_order_code, waybill, cod_amount, draft_hash) VALUES ($1, $2, $3, $4, $5::numeric, $6)', [
        ctx.tenantId,
        ctx.account.id,
        draft.clientOrderCode,
        waybill,
        cod,
        draftHash(draft),
      ]);
      // The order now exists at the "carrier"; these faults lose or garble the answer.
      if (fault === 'TIMEOUT_AFTER_CREATE') return { kind: 'UNKNOWN', reason: 'TIMEOUT' };
      if (fault === 'MALFORMED') return { kind: 'UNKNOWN', reason: 'MALFORMED' };
      return { kind: 'SUCCEEDED', ref: { waybill, clientOrderCode: draft.clientOrderCode }, codAccepted: cod };
    });
  }

  async findByClientCode(ctx: CarrierContext, clientOrderCode: string): Promise<CarrierLookupResult> {
    this.assertOwn(ctx);
    this.calls.lookup++;
    return this.tx.inTenant({ tenantId: ctx.tenantId }, async (t) => {
      if ((await this.nextFault(t, ctx, true)) === 'LOOKUP_UNAVAILABLE') return { kind: 'UNAVAILABLE' };
      const o = await this.find(t, ctx, clientOrderCode);
      return o ? { kind: 'FOUND', ref: { waybill: o.waybill, clientOrderCode }, codAccepted: o.cod } : { kind: 'ABSENT' };
    });
  }

  /** The simulator's tracking feed for a waybill, in the order it was reported (not necessarily by time). */
  requestFollowUp(ctx: CarrierContext, p: { waybill: string; message: string }): Promise<{ kind: 'SENT' } | { kind: 'UNAVAILABLE' }> {
    this.assertOwn(ctx);
    this.followUps.push({ tenantId: ctx.tenantId, ...p });
    return Promise.resolve({ kind: 'SENT' });
  }

  async trackingEvents(ctx: CarrierContext, waybill: string): Promise<{ kind: 'OK'; events: RawTrackingEvent[] } | { kind: 'UNAVAILABLE' }> {
    this.assertOwn(ctx);
    return this.tx.inTenant({ tenantId: ctx.tenantId }, async (t) => {
      const rows = await queryMany(
        t,
        z.object({ id: z.string(), raw: z.string(), at: z.date() }),
        'SELECT id, raw_status AS raw, occurred_at AS at FROM carrier_sim_events WHERE shipping_account_id = $1 AND waybill = $2 ORDER BY created_at, id',
        [ctx.account.id, waybill],
      );
      return { kind: 'OK', events: rows.map((r) => ({ carrierEventId: r.id, rawStatus: r.raw, occurredAt: r.at })) };
    });
  }

  private assertOwn(ctx: CarrierContext) {
    if (!ctx.account.isSimulated || ctx.account.carrierCode !== this.carrier) throw new Error('the simulator only serves simulated accounts of its carrier');
  }

  private find(t: Tx, ctx: CarrierContext, code: string) {
    return queryOne(t, z.object({ waybill: z.string(), cod: z.string() }), 'SELECT waybill, cod_amount::text AS cod FROM carrier_sim_orders WHERE shipping_account_id = $1 AND client_order_code = $2', [
      ctx.account.id,
      code,
    ]);
  }

  /** Consumes the oldest pending fault of the call type (lookups only consume LOOKUP_UNAVAILABLE). */
  private async nextFault(t: Tx, ctx: CarrierContext, lookup: boolean): Promise<SimFaultKind | undefined> {
    const f = await queryOne(
      t,
      z.object({ id: z.string(), kind: z.enum(['TIMEOUT_AFTER_CREATE', 'TIMEOUT_BEFORE_CREATE', 'HTTP_5XX', 'REJECT', 'MALFORMED', 'COD_MISMATCH', 'LOOKUP_UNAVAILABLE']) }),
      `SELECT id, kind FROM carrier_sim_faults
        WHERE shipping_account_id = $1 AND consumed_at IS NULL AND (kind = 'LOOKUP_UNAVAILABLE') = $2
        ORDER BY created_at, id LIMIT 1 FOR UPDATE SKIP LOCKED`,
      [ctx.account.id, lookup],
    );
    if (!f) return undefined;
    await execute(t, 'UPDATE carrier_sim_faults SET consumed_at = clock_timestamp() WHERE id = $1', [f.id]);
    return f.kind;
  }
}
