import { Injectable } from '@nestjs/common';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { SubmissionGate, type OpenedSubmission } from '../../exports/application/submission-gate';
import { MarkStaleVersions } from '../../exports/application/versions';
import { Outbox } from '../../outbox/application/outbox.port';
import { clientOrderCode, type CarrierCreateResult, type CarrierLookupResult, type CarrierOrderDraft } from '../domain/carrier';
import { CarrierAdapters, CarrierResultRepository, OrderAlreadySubmittedError, ShippingAccountRepository, type CarrierAdapter, type CarrierResultRow, type ResultStatus, type ShippingAccountRow } from './ports';

export interface Actor {
  tenantId: string;
  userId: string | null;
}

export type SubmitOutcome =
  | { outcome: 'REFUSED'; reason: string }
  | { outcome: 'IN_PROGRESS'; resultId: string }
  | { outcome: ResultStatus; resultId: string; waybill: string | null; codAccepted: string | null; errorCode: string | null; exceptionCode: string | null; alreadyDone: boolean };

type Plan =
  | { kind: 'done'; out: SubmitOutcome }
  | { kind: 'call'; mode: 'CREATE'; resultId: string; draft: CarrierOrderDraft; account: ShippingAccountRow; adapter: CarrierAdapter }
  | { kind: 'call'; mode: 'LOOKUP'; resultId: string; clientOrderCode: string; account: ShippingAccountRow; adapter: CarrierAdapter };

/**
 * Submits one approved export item to its carrier (INTEGRATION_SPECIFICATION §3; ORDER_APPROVAL §7).
 * THE ONLY CALLER OF `CarrierAdapter.createOrder` (lint rule, layer 4).
 *  1. In a transaction: layer 1 (approved, not invalidated, current version), layer 2 (the order recomputed
 *     from live data equals the frozen item), then the submission record is written — the DB-4/DB-6
 *     trigger re-checks the approval and the COD (layer 3) — and committed BEFORE the call.
 *  2. The carrier call, outside any transaction.
 *  3. In a transaction: the outcome. A lost or garbled answer becomes UNKNOWN and is resolved by a lookup
 *     with our client order code, never by resending (SHP-01). Re-running a succeeded item does nothing (APR-05).
 * One live submission per order (ADR-016 D2.2/D2.3): an order with a live row of another export item is refused
 * ORDER_ALREADY_SUBMITTED before any call. Two workers racing past that check meet the unique index of 0041: the
 * second insert waits, then fails; its transaction is aborted, so the refusal is audited in a fresh one (R-16).
 */
@Injectable()
export class SubmitApprovedItem {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly gate: SubmissionGate,
    private readonly results: CarrierResultRepository,
    private readonly accounts: ShippingAccountRepository,
    private readonly adapters: CarrierAdapters,
    private readonly markStale: MarkStaleVersions,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  async execute(actor: Actor, p: { approvalItemId: string; shippingAccountId: string }): Promise<SubmitOutcome> {
    let stale: string | null = null;
    let plan: Plan;
    try {
      plan = await this.plan(actor, p, (orderId) => (stale = orderId));
    } catch (err) {
      if (!(err instanceof OrderAlreadySubmittedError)) throw err;
      // R-16: the plan transaction was aborted and rolled back; the refusal is recorded in a fresh one. No carrier call.
      // If this transaction fails too (database outage), the error reaches the caller and no refusal is audited; nothing
      // was sent, so that is safe, and a dispatch retries the item.
      return this.tx.inTenant(actor, (t) => this.refuse(t, actor, p.approvalItemId, 'ORDER_ALREADY_SUBMITTED', { orderId: err.orderId, detectedBy: 'UNIQUE_INDEX' }));
    }
    return this.carry(actor, plan, stale);
  }

  /** Step 1: the checks and the submission record, committed before the call. */
  private plan(actor: Actor, p: { approvalItemId: string; shippingAccountId: string }, markStale: (orderId: string) => void): Promise<Plan> {
    return this.tx.inTenant(actor, async (t): Promise<Plan> => {
      const g = await this.gate.load(t, actor.tenantId, p.approvalItemId);
      const known = g.ok ? g.facts : g.facts;
      if (!known) return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'NOT_FOUND') };
      const account = await this.accounts.get(t, p.shippingAccountId);
      if (!account || account.status !== 'active') return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'SHIPPING_ACCOUNT_UNAVAILABLE') };
      const adapter = this.adapters.for(account);
      if (!adapter) return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'CARRIER_ADAPTER_UNAVAILABLE') };
      if (known.isSimulated && !account.isSimulated) return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'SIMULATED_DATA_TO_REAL_CARRIER') };

      const existing = await this.results.forExportItem(t, known.exportItemId, true);
      // MANUAL_SUBMITTING: a File B placeholder of this item (11.B.6); the API never sends it, it only reports it.
      if (existing && ['SUCCEEDED', 'FAILED_FINAL', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING'].includes(existing.status)) return { kind: 'done', out: view(existing, true) };
      if (existing && existing.shippingAccountId !== account.id) return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'SHIPPING_ACCOUNT_MISMATCH') };
      if (existing?.status === 'REQUESTING' && existing.leaseActive) return { kind: 'done', out: { outcome: 'IN_PROGRESS', resultId: existing.id } };

      // A lost answer is looked up even if the approval was invalidated since: the order may already exist at the carrier.
      // Z-6 (11.B.8a): a row with an uncertain send and no verified ABSENT is never resent, whatever its status; it is
      // looked up instead. Limits, recorded in the 11.B.8a Task Record: a FAILED_RETRYABLE row written by the old rules
      // carries no marker and is resent; and an uncertain send after a verified ABSENT keeps both timestamps, so this
      // test alone would not see it (no path leads such a row back to FAILED_RETRYABLE today: Q4 sends it to manual).
      const unverified = existing !== undefined && existing.uncertainAt !== null && existing.absenceVerifiedAt === null;
      if (existing && (existing.status === 'UNKNOWN_NEEDS_RECONCILIATION' || existing.status === 'REQUESTING' || (existing.status === 'FAILED_RETRYABLE' && unverified))) {
        // R-12: a lease that expired while REQUESTING is an uncertain outcome.
        if (existing.status === 'REQUESTING') await this.results.markUncertain(t, existing.id);
        await this.results.lease(t, existing.id);
        return { kind: 'call', mode: 'LOOKUP', resultId: existing.id, clientOrderCode: existing.clientOrderCode, account, adapter };
      }
      // Layer 1: anything new needs a valid approval.
      if (!g.ok) return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, g.refusal) };
      const f = g.facts;
      // ADR-016 D2.3: the order already has a live submission through another export item (another version or batch,
      // or a portal import). Nothing is sent; that live row keeps its own path (an unknown one is only looked up, SHP-01).
      const live = await this.results.liveForOrder(t, f.orderId, f.exportItemId);
      if (live) {
        const detail = { orderId: f.orderId, liveResultId: live.id, liveStatus: live.status, liveSource: live.source, detectedBy: 'PRECHECK' };
        return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'ORDER_ALREADY_SUBMITTED', detail) };
      }
      const draft = toDraft(actor.tenantId, f, account);
      // Layer 2: nothing is created at the carrier for an order that changed after approval.
      if (!(await this.gate.stillFresh(t, actor, f))) {
        markStale(f.orderId);
        return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'STALE_ITEM') };
      }
      let id: string;
      if (existing) {
        await this.results.restart(t, existing.id);
        id = existing.id;
      } else {
        id = await this.results.insertRequesting(t, {
          tenantId: actor.tenantId,
          approvalItemId: f.approvalItemId,
          decisionId: f.decisionId,
          versionId: f.versionId,
          exportItemId: f.exportItemId,
          orderId: f.orderId,
          shippingAccountId: account.id,
          carrierCode: account.carrierCode,
          clientOrderCode: draft.clientOrderCode,
          codSent: f.finalCod,
          isSimulated: account.isSimulated,
          createdBy: actor.userId,
        });
      }
      const issues = adapter.validate(draft);
      if (issues.length > 0) {
        await this.finish(t, actor, id, { status: 'FAILED_FINAL', errorCode: `VALIDATION: ${issues.map((i) => `${i.field}:${i.code}`).join(', ')}`.slice(0, 500) });
        const r = await this.results.get(t, id);
        return { kind: 'done', out: view(r!, false) };
      }
      await this.audit.record(t, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'shipping.submission_requested',
        entityType: 'carrier_result',
        entityId: id,
        data: { approvalItemId: f.approvalItemId, exportItemId: f.exportItemId, carrier: account.carrierCode, codSent: f.finalCod, clientOrderCode: draft.clientOrderCode, attempt: (existing?.attempts ?? 0) + 1 },
      });
      return { kind: 'call', mode: 'CREATE', resultId: id, draft, account, adapter };
    });
  }

  /** Steps 2 and 3: the carrier call outside any transaction, then its outcome. */
  private async carry(actor: Actor, plan: Plan, stale: string | null): Promise<SubmitOutcome> {
    if (stale) await this.markStale.execute(actor, { orderId: stale }, 'changed after approval (detected before the carrier call)');
    if (plan.kind === 'done') return plan.out;

    const ctx = { tenantId: actor.tenantId, account: plan.account };
    let created: CarrierCreateResult | undefined;
    let found: CarrierLookupResult | undefined;
    try {
      if (plan.mode === 'CREATE') created = await plan.adapter.createOrder(ctx, plan.draft);
      else found = plan.adapter.capabilities.lookupByClientCode ? await plan.adapter.findByClientCode(ctx, plan.clientOrderCode) : undefined;
    } catch {
      // Y-2 (11.B.8a): a lookup that throws is a lookup error, kept UNKNOWN; a create that throws is a lost answer.
      if (plan.mode === 'LOOKUP') found = { kind: 'UNAVAILABLE' };
      else created = { kind: 'UNKNOWN', reason: 'NETWORK' };
    }

    return this.tx.inTenant(actor, async (t) => {
      const r = await this.results.get(t, plan.resultId, true);
      if (!r) throw new Error('submission record vanished');
      const codSent = r.codSent;
      const success = async (waybill: string, codAccepted: string) =>
        this.finish(t, actor, r.id, { status: 'SUCCEEDED', waybill, codAccepted, errorCode: null, exceptionCode: codAccepted === codSent ? null : 'CARRIER_COD_MISMATCH' });
      // R-12 (11.B.8a): every uncertain outcome marks the row (uncertain_at, never cleared); it is then only looked up.
      const unknown = (errorCode: string) => this.finish(t, actor, r.id, { status: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode, uncertain: true });
      if (plan.mode === 'LOOKUP') {
        if (!found) await this.finish(t, actor, r.id, { status: 'MANUAL_RECONCILIATION', errorCode: 'LOOKUP_NOT_SUPPORTED' });
        else if (found.kind === 'FOUND') await success(found.ref.waybill, found.codAccepted);
        else if (found.kind === 'ABSENT') await this.absent(t, actor, r, plan);
        else await unknown('LOOKUP_UNAVAILABLE'); // Y-2: a lookup error keeps UNKNOWN, never a resend
      } else if (created) {
        if (created.kind === 'SUCCEEDED') await success(created.ref.waybill, created.codAccepted);
        // The carrier says it already has our code: never resend; find it instead.
        // It is remembered (duplicate_code_seen_at): a later ABSENT contradicts it and is never evidence (E-3).
        else if (created.kind === 'REJECTED' && created.code === 'DUPLICATE_CLIENT_ORDER_CODE')
          await this.finish(t, actor, r.id, { status: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode: created.code, uncertain: true, duplicateSeen: true });
        else if (created.kind === 'REJECTED') await this.finish(t, actor, r.id, { status: 'FAILED_FINAL', errorCode: created.code });
        // W-1: only a failure the adapter proves happened before the request reached the carrier may be resent at once;
        // any other retryable failure (a 5xx) is possibly accepted: UNKNOWN, marked, looked up.
        else if (created.kind === 'FAILED' && created.retryable && plan.adapter.capabilities.preSendErrors.includes(created.code)) await this.finish(t, actor, r.id, { status: 'FAILED_RETRYABLE', errorCode: created.code });
        else if (created.kind === 'FAILED' && created.retryable) await unknown(created.code);
        else if (created.kind === 'FAILED') await this.finish(t, actor, r.id, { status: 'FAILED_FINAL', errorCode: created.code });
        else await unknown(created.reason);
      }
      const after = await this.results.get(t, r.id);
      return view(after!, false);
    });
  }

  /**
   * An explicit "no such order" (ADR-016 Y-1, Z-1, W-2). It is evidence of ABSENT only when E-1 … E-5 all hold:
   * - E-1: the lookup went to the row's own account (the plan refuses SHIPPING_ACCOUNT_MISMATCH before) and carrier;
   * - E-2: it asked for exactly the row's client order code;
   * - E-3: the adapter answered ABSENT, not an error or an empty answer (those are UNAVAILABLE), and the carrier never
   *   said it holds this code (a DUPLICATE_CLIENT_ORDER_CODE answer contradicts any later ABSENT);
   * - E-4: the adapter carries a verified declaration with no visibility delay. A declaration with a delay is not
   *   accepted yet: the time of the last send is not recorded (11.B.8b), so the delay cannot be measured;
   * - E-5: the code is built from this export item only and is unique per shop (UNIQUE (tenant_id, client_order_code)).
   * Then FAILED_RETRYABLE with `absence_verified_at`, and the evidence is audited. Otherwise MANUAL_RECONCILIATION,
   * never a resend. A row whose absence was already verified once (a second uncertain send after a resend) cannot
   * record new evidence (founder decision 11.B.8 Q4): MANUAL_RECONCILIATION.
   */
  private async absent(t: Tx, actor: Actor, r: CarrierResultRow, plan: Extract<Plan, { kind: 'call'; mode: 'LOOKUP' }>): Promise<void> {
    const proof = plan.adapter.capabilities.absenceProof;
    const e = {
      e1: r.shippingAccountId === plan.account.id && r.carrierCode === plan.account.carrierCode,
      e2: r.clientOrderCode === plan.clientOrderCode,
      e3: r.duplicateCodeSeenAt === null,
      e4: proof !== null && proof.visibilityDelayMs === 0,
      e5: true,
    };
    const verified = e.e1 && e.e2 && e.e3 && e.e4 && e.e5;
    const reason = !verified ? 'ABSENT_NOT_VERIFIED' : r.absenceVerifiedAt !== null ? 'ABSENCE_ALREADY_RECORDED' : null;
    await this.audit.record(t, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: 'shipping.absence_checked',
      entityType: 'carrier_result',
      entityId: r.id,
      data: { carrier: plan.account.carrierCode, shippingAccountId: plan.account.id, clientOrderCode: plan.clientOrderCode, answer: 'ABSENT', criteria: e, simulated: plan.account.isSimulated, outcome: reason ?? 'ABSENT_VERIFIED' },
    });
    if (reason) await this.finish(t, actor, r.id, { status: 'MANUAL_RECONCILIATION', errorCode: reason });
    else await this.finish(t, actor, r.id, { status: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED', absenceVerified: true });
  }

  private async finish(t: Tx, actor: Actor, id: string, r: { status: ResultStatus; waybill?: string; codAccepted?: string; errorCode?: string | null; exceptionCode?: string | null; uncertain?: boolean; absenceVerified?: boolean; duplicateSeen?: boolean }): Promise<void> {
    await this.results.record(t, id, r);
    const row = await this.results.get(t, id);
    if (!row) return;
    const data = { status: r.status, waybill: r.waybill ?? null, codSent: row.codSent, codAccepted: r.codAccepted ?? null, errorCode: r.errorCode ?? null, exceptionCode: r.exceptionCode ?? null, attempts: row.attempts };
    await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'shipping.submission_result', entityType: 'carrier_result', entityId: id, data });
    const payload = { resultId: id, versionId: row.versionId, exportItemId: row.exportItemId, status: r.status };
    if (r.status === 'SUCCEEDED') await this.outbox.enqueue(t, actor.tenantId, 'carrier.item_succeeded', payload);
    if (r.status === 'FAILED_FINAL' || r.status === 'FAILED_RETRYABLE') await this.outbox.enqueue(t, actor.tenantId, 'carrier.item_failed', payload);
    if (r.exceptionCode === 'CARRIER_COD_MISMATCH') await this.outbox.enqueue(t, actor.tenantId, 'carrier.cod_mismatch', { ...payload, codSent: row.codSent, codAccepted: r.codAccepted ?? null });
  }

  private async refuse(t: Tx, actor: Actor, approvalItemId: string, reason: string, detail: Record<string, string> = {}): Promise<SubmitOutcome> {
    await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'shipping.submission_refused', entityType: 'approval_item', entityId: approvalItemId, data: { reason, ...detail } });
    return { outcome: 'REFUSED', reason };
  }
}

function view(r: CarrierResultRow, alreadyDone: boolean): SubmitOutcome {
  return { outcome: r.status, resultId: r.id, waybill: r.waybill, codAccepted: r.codAccepted, errorCode: r.lastErrorCode, exceptionCode: r.exceptionCode, alreadyDone };
}

/** The carrier draft from the frozen item only: the COD is exactly the frozen final_cod (DB-6). */
function toDraft(tenantId: string, f: OpenedSubmission, account: ShippingAccountRow): CarrierOrderDraft {
  const r = f.row;
  return {
    clientOrderCode: clientOrderCode(tenantId, f.exportItemId),
    recipient: { name: r.customerName, phone: r.phone, addressLine: r.addressLine, wardCode: r.wardCode, wardName: r.wardName, provinceCode: r.provinceCode, provinceName: r.provinceName },
    items: r.products.map((name, n) => ({ name: r.variants[n] ? `${name} ${r.variants[n]}` : name, quantity: r.quantities[n] ?? 0 })),
    codAmount: f.finalCod,
    merchandiseValue: f.merchandiseTotal,
    note: r.deliveryNotes,
    service: account.defaultService,
  };
}
