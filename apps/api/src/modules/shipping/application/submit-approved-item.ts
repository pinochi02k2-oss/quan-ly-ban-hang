import { Injectable } from '@nestjs/common';
import { Clock } from '../../../shared/application/clock';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { SubmissionGate, type OpenedSubmission } from '../../exports/application/submission-gate';
import { MarkStaleVersions } from '../../exports/application/versions';
import { Outbox } from '../../outbox/application/outbox.port';
import { clientOrderCode, type CarrierCreateResult, type CarrierLookupResult, type CarrierOrderDraft } from '../domain/carrier';
import { nothingAtCarrier } from '../domain/late-waybill';
import { isNoLookup, LOOKUP_DEFER_MS, nextLookupAt, NO_LOOKUP_THRESHOLD, thresholdReached, undecidedThresholdReached, type NoLookup } from '../domain/lookup-schedule';
import { OrderHoldRepository } from './order-hold-ports';
import { CarrierAdapters, CarrierResultRepository, OrderAlreadySubmittedError, ShippingAccountRepository, type CarrierAdapter, type CarrierResultRow, type RecordOutcome, type ResultStatus, type ShippingAccountRow } from './ports';
import { preSendErrorsOf } from './pre-send-errors';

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
  | { kind: 'call'; mode: 'LOOKUP'; resultId: string; clientOrderCode: string; account: ShippingAccountRow; adapter: CarrierAdapter; from: ResultStatus };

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
    private readonly clock: Clock,
    private readonly holds: OrderHoldRepository,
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
      // R-10 S1 (Round 27: policies, orders, then carrier rows): held until the commit, so the approval of a policy that
      // decides on the COD, a payment, an edit or a statement import on this order waits until the REQUESTING row is written.
      await this.gate.lockMoneyPolicies(t);
      await this.gate.lockOrderShared(t, known.orderId);
      // 12b (HD-3): the hold row is read right after the order lock (order, hold, then carrier rows: design §7); it is acted on
      // only where something could be created or resent, below. A lookup is never blocked.
      const hold = await this.holds.get(t, known.orderId);
      // 11.E-B8: likewise for an open request to change the order.
      const request = await this.results.openChangeRequest(t, known.orderId);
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
        if (existing.status === 'REQUESTING') await this.results.markUncertain(t, existing.id, new Date(this.clock.now()));
        await this.results.lease(t, existing.id);
        return { kind: 'call', mode: 'LOOKUP', resultId: existing.id, clientOrderCode: existing.clientOrderCode, account, adapter, from: existing.status };
      }
      // Layer 1: anything new needs a valid approval.
      if (!g.ok) {
        // O-08: an item that can no longer be sent (its approval was invalidated, or its version is no longer current or submittable) closes its own failed row (founder decision 2026-12-17 added APPROVAL_INVALIDATED, the common case after a recheck).
        if ((g.refusal === 'APPROVAL_INVALIDATED' || g.refusal === 'VERSION_NOT_CURRENT' || g.refusal === 'VERSION_NOT_SUBMITTABLE') && hold?.state !== 'OPEN' && !request && (await this.closeFailedRetry(t, actor, existing, adapter.capabilities.preSendErrors, p.approvalItemId, g.refusal)))
          markStale(known.orderId); // the current version still lists the order as already submitted: recheck it after the commit
        return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, g.refusal) };
      }
      const f = g.facts;
      // ADR-016 D2.3: the order already has a live submission through another export item (another version or batch,
      // or a portal import). Nothing is sent; that live row keeps its own path (an unknown one is only looked up, SHP-01).
      const live = await this.results.liveForOrder(t, f.orderId, f.exportItemId);
      if (live) {
        const detail = { orderId: f.orderId, liveResultId: live.id, liveStatus: live.status, liveSource: live.source, detectedBy: 'PRECHECK' };
        return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'ORDER_ALREADY_SUBMITTED', detail) };
      }
      // ADR-016 K-2 (0055): an order whose late waybill was kept is carrier-locked like an order with a live row, for any version.
      const adoption = await this.results.adoptionOfOrder(t, f.orderId);
      if (adoption) return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'ORDER_ALREADY_SUBMITTED', { orderId: f.orderId, adoptionId: adoption.id, detectedBy: 'ADOPTION' }) };
      // 12b (HD-3): while the order's hold is OPEN nothing that could create a waybill runs, for any version and any
      // carrier. Read at the top, after the order lock; the lookup branch above is not blocked.
      if (hold?.state === 'OPEN') return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'ORDER_HOLD_OPEN', { orderId: f.orderId, holdId: hold.id, caseNo: String(hold.caseNo) }) };
      if (request) return { kind: 'done', out: await this.refuse(t, actor, p.approvalItemId, 'CHANGE_REQUEST_OPEN', { orderId: f.orderId, changeRequestId: request.id }) };
      const draft = toDraft(actor.tenantId, f, account);
      // Layer 2: nothing is created at the carrier for an order that changed after approval.
      if (!(await this.gate.stillFresh(t, actor, f))) {
        markStale(f.orderId);
        await this.closeFailedRetry(t, actor, existing, adapter.capabilities.preSendErrors, p.approvalItemId, 'STALE_ITEM'); // the hold and the request were checked above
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
        await this.finish(t, actor, id, { status: 'FAILED_FINAL', at: new Date(this.clock.now()), errorCode: `VALIDATION: ${issues.map((i) => `${i.field}:${i.code}`).join(', ')}`.slice(0, 500) });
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
      // 11.B.8b: the time of this send (E-4 delay, OD-2 first lookup); no lookup of it yet.
      await this.results.markSent(t, id, new Date(this.clock.now()));
      return { kind: 'call', mode: 'CREATE', resultId: id, draft, account, adapter };
    });
  }

  /** Steps 2 and 3: the carrier call outside any transaction, then its outcome. */
  private async carry(actor: Actor, plan: Plan, stale: string | null): Promise<SubmitOutcome> {
    if (stale) await this.recheck(actor, stale, 'changed after approval (detected before the carrier call)');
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
      // 11.B.8b: another path settled the row while this lookup was at the carrier (a dispatch, a scheduled run, an
      // import): its outcome stands; this answer is not written over it.
      if (plan.mode === 'LOOKUP' && r.status !== plan.from) return view(r, true);
      const codSent = r.codSent;
      const now = new Date(this.clock.now());
      const lookup = plan.mode === 'LOOKUP';
      // Every outcome is stamped with the application's clock; a lookup counts one more lookup of the latest send.
      const write = (o: Omit<RecordOutcome, 'at' | 'lookup'>) => this.finish(t, actor, r.id, { ...o, at: now, lookup });
      const success = async (waybill: string, codAccepted: string) => write({ status: 'SUCCEEDED', waybill, codAccepted, errorCode: null, exceptionCode: codAccepted === codSent ? null : 'CARRIER_COD_MISMATCH' });
      // R-12 (11.B.8a): every uncertain outcome marks the row (uncertain_at, never cleared); it is then only looked up, on
      // its schedule (11.B.8b). Past the 24-hour threshold, a lookup error ends in MANUAL_RECONCILIATION (NR-2, OD-1).
      const unknown = async (errorCode: string, duplicateSeen = false) => {
        const lookups = lookup ? r.lookupsSinceSend + 1 : 0;
        const uncertainAt = r.uncertainAt ?? now;
        if (lookup && thresholdReached({ uncertainAt, lookupsSinceSend: lookups, now })) return write({ status: 'MANUAL_RECONCILIATION', errorCode: 'LOOKUP_THRESHOLD', uncertain: true });
        return write({ status: 'UNKNOWN_NEEDS_RECONCILIATION', errorCode, uncertain: true, duplicateSeen, nextLookupAt: nextLookupAt({ uncertainAt, lastSentAt: r.lastSentAt, lookupsSinceSend: lookups, now }) });
      };
      if (plan.mode === 'LOOKUP') {
        if (!found) await write({ status: 'MANUAL_RECONCILIATION', errorCode: 'LOOKUP_NOT_SUPPORTED' });
        else if (found.kind === 'FOUND') await success(found.ref.waybill, found.codAccepted);
        else if (found.kind === 'ABSENT') await this.absent(t, actor, r, plan, now);
        else await unknown('LOOKUP_UNAVAILABLE'); // Y-2: a lookup error keeps UNKNOWN, never a resend
      } else if (created) {
        if (created.kind === 'SUCCEEDED') await success(created.ref.waybill, created.codAccepted);
        // The carrier says it already has our code: never resend; find it instead.
        // It is remembered (duplicate_code_seen_at): a later ABSENT contradicts it and is never evidence (E-3).
        else if (created.kind === 'REJECTED' && created.code === 'DUPLICATE_CLIENT_ORDER_CODE') await unknown(created.code, true);
        else if (created.kind === 'REJECTED') await write({ status: 'FAILED_FINAL', errorCode: created.code });
        // W-1: only a failure the adapter proves happened before the request reached the carrier may be resent at once;
        // any other retryable failure (a 5xx) is possibly accepted: UNKNOWN, marked, looked up.
        else if (created.kind === 'FAILED' && created.retryable && plan.adapter.capabilities.preSendErrors.includes(created.code)) await write({ status: 'FAILED_RETRYABLE', errorCode: created.code });
        else if (created.kind === 'FAILED' && created.retryable) await unknown(created.code);
        else if (created.kind === 'FAILED') await write({ status: 'FAILED_FINAL', errorCode: created.code });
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
   * - E-4: the adapter carries a verified declaration, and its visibility delay has passed since the latest send
   *   (`last_sent_at`, 11.B.8b; a row with no recorded send is accepted only with no delay);
   * - E-5: the code is built from this export item only and is unique per shop (UNIQUE (tenant_id, client_order_code)).
   * Then FAILED_RETRYABLE with `absence_verified_at`, and the evidence is audited. Otherwise MANUAL_RECONCILIATION,
   * never a resend. A row whose absence was already verified once (a second uncertain send after a resend) cannot
   * record new evidence (founder decision 11.B.8 Q4): MANUAL_RECONCILIATION.
   */
  private async absent(t: Tx, actor: Actor, r: CarrierResultRow, plan: Extract<Plan, { kind: 'call'; mode: 'LOOKUP' }>, now: Date): Promise<void> {
    const proof = plan.adapter.capabilities.absenceProof;
    const delayPassed = proof !== null && (proof.visibilityDelayMs === 0 || (r.lastSentAt !== null && now.getTime() - r.lastSentAt.getTime() >= proof.visibilityDelayMs));
    const e = {
      e1: r.shippingAccountId === plan.account.id && r.carrierCode === plan.account.carrierCode,
      e2: r.clientOrderCode === plan.clientOrderCode,
      e3: r.duplicateCodeSeenAt === null,
      e4: delayPassed,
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
    if (reason) await this.finish(t, actor, r.id, { status: 'MANUAL_RECONCILIATION', errorCode: reason, at: now, lookup: true });
    else await this.finish(t, actor, r.id, { status: 'FAILED_RETRYABLE', errorCode: 'ABSENT_VERIFIED', absenceVerified: true, at: now, lookup: true });
  }

  /**
   * The scheduled lookup of one UNKNOWN row (11.B.8b), claimed by `RunDueLookups`. It looks up only, through the same
   * outcome rules as a dispatch: FOUND, a verified ABSENT, MANUAL_RECONCILIATION, or UNKNOWN with its next slot. It
   * does not depend on the approval still being effective (the order may exist at the carrier). Returns the outcome,
   * or null when the row is no longer UNKNOWN or still has to wait because its account or adapter cannot be used.
   */
  async lookupDue(actor: Actor, resultId: string, claim: Date): Promise<{ outcome: ResultStatus; versionId: string } | null> {
    const plan = await this.tx.inTenant(actor, async (t): Promise<{ versionId: string; call: Plan } | { versionId: string; outcome: ResultStatus } | null> => {
      const r = await this.claimed(t, resultId, claim);
      if (!r) return null;
      const account = r.shippingAccountId ? await this.accounts.get(t, r.shippingAccountId) : undefined;
      const adapter = account ? this.adapters.for(account) : undefined;
      // No usable account (disabled, gone) or no adapter: the carrier is not called with it.
      if (!account || account.status !== 'active' || !adapter) return this.noLookup(t, actor, r, 'LOOKUP_NOT_POSSIBLE');
      await this.results.lease(t, r.id);
      return { versionId: r.versionId, call: { kind: 'call', mode: 'LOOKUP', resultId: r.id, clientOrderCode: r.clientOrderCode, account, adapter, from: 'UNKNOWN_NEEDS_RECONCILIATION' } };
    });
    if (!plan || 'outcome' in plan) return plan;
    const out = await this.carry(actor, plan.call, null);
    return out.outcome === 'REFUSED' || out.outcome === 'IN_PROGRESS' ? null : { outcome: out.outcome, versionId: plan.versionId };
  }

  /** The lookup of a claimed row failed inside LSC (step 13.F). In a transaction of its own; a claim that has passed to another run does nothing. */
  lookupFailed(actor: Actor, resultId: string, claim: Date): Promise<{ outcome: ResultStatus; versionId: string } | null> {
    return this.tx.inTenant(actor, async (t) => {
      const r = await this.claimed(t, resultId, claim);
      return r ? this.noLookup(t, actor, r, 'LOOKUP_ERROR') : null;
    });
  }

  /** The claim is the run's token: a row re-claimed by another run after this claim lapsed is that run's now. */
  private async claimed(t: Tx, resultId: string, claim: Date): Promise<CarrierResultRow | undefined> {
    const r = await this.results.get(t, resultId, true);
    return r?.status === 'UNKNOWN_NEEDS_RECONCILIATION' && r.lookupLeaseUntil?.getTime() === claim.getTime() ? r : undefined;
  }

  /**
   * An attempt that made no lookup (step 13.F). The row waits an hour and remembers why; past 24 hours the second such attempt
   * gives it to a person, as a failed lookup does (N-3, NR-2, OD-1). It is no lookup, so `lookups_since_send` stays: an account
   * that works again gets its two lookups. Nothing is sent, and nothing here is evidence that the carrier has no parcel.
   */
  private async noLookup(t: Tx, actor: Actor, r: CarrierResultRow, cause: NoLookup): Promise<{ outcome: ResultStatus; versionId: string } | null> {
    const now = new Date(this.clock.now());
    if (undecidedThresholdReached({ uncertainAt: r.uncertainAt ?? now, lookupsSinceSend: r.lookupsSinceSend, attemptedBefore: isNoLookup(r.lastErrorCode), now })) {
      await this.finish(t, actor, r.id, { status: 'MANUAL_RECONCILIATION', errorCode: NO_LOOKUP_THRESHOLD[cause], uncertain: true, at: now });
      return { outcome: 'MANUAL_RECONCILIATION', versionId: r.versionId };
    }
    await this.results.deferLookup(t, r.id, { until: new Date(now.getTime() + LOOKUP_DEFER_MS), cause, at: now });
    return null;
  }

  private async finish(t: Tx, actor: Actor, id: string, r: RecordOutcome): Promise<void> {
    await this.results.record(t, id, r);
    const row = await this.results.get(t, id);
    if (!row) return;
    const data = { status: r.status, waybill: r.waybill ?? null, codSent: row.codSent, codAccepted: r.codAccepted ?? null, errorCode: r.errorCode ?? null, exceptionCode: r.exceptionCode ?? null, attempts: row.attempts };
    await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'shipping.submission_result', entityType: 'carrier_result', entityId: id, data });
    // 11.B.9a (ADR-016 O-13, founder decision Q6): a row entering MANUAL_RECONCILIATION gets a reconciliation request
    // opened by the system (no requester), in the same transaction; ResolveCarrierOutcome answers it.
    if (r.status === 'MANUAL_RECONCILIATION' && (await this.results.openReconciliationRequest(t, { tenantId: actor.tenantId, resultId: id, requestedBy: null, reason: r.errorCode || 'MANUAL_RECONCILIATION' })))
      await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: null, action: 'carrier.reconciliation_requested', entityType: 'carrier_result', entityId: id, data: { by: 'SYSTEM', reason: r.errorCode ?? null } });
    const payload = { resultId: id, versionId: row.versionId, exportItemId: row.exportItemId, status: r.status };
    if (r.status === 'SUCCEEDED') await this.outbox.enqueue(t, actor.tenantId, 'carrier.item_succeeded', payload);
    if (r.status === 'FAILED_FINAL' || r.status === 'FAILED_RETRYABLE') await this.outbox.enqueue(t, actor.tenantId, 'carrier.item_failed', payload);
    if (r.exceptionCode === 'CARRIER_COD_MISMATCH') await this.outbox.enqueue(t, actor.tenantId, 'carrier.cod_mismatch', { ...payload, codSent: row.codSent, codAccepted: r.codAccepted ?? null });
  }

  /**
   * O-08 (ADR-016, founder decision 2026-12-17, option A): a FAILED_RETRYABLE row whose item can no longer be sent (STALE_ITEM, APPROVAL_INVALIDATED,
   * VERSION_NOT_CURRENT, VERSION_NOT_SUBMITTABLE) stays live and locks the order for ever. It is closed FAILED_FINAL
   * (`STALE_AFTER_FAILURE`) when nothing can exist at the carrier: the row was never marked uncertain (its only failures were
   * pre-send errors, W-1), or its absence was verified (E-1 … E-5) and either no send came after that verification or the later
   * send failed with an error the adapter declares pre-send (it never reached the carrier, W-1). An uncertain row without verified
   * absence, a verified row whose later send may have reached the carrier, and every other status are left as they are. Runs under the order share lock and the row lock the plan already holds.
   * Nothing is sent; the caller still answers REFUSED with the original reason. Returns whether the row was closed (the caller then
   * rechecks the order's current version after the commit, which listed the order as already submitted while the row was live).
   */
  private async closeFailedRetry(t: Tx, actor: Actor, row: CarrierResultRow | undefined, preSendErrors: readonly string[], approvalItemId: string, reason: string): Promise<boolean> {
    if (!row || row.status !== 'FAILED_RETRYABLE') return false;
    const c2 = nothingAtCarrier(row, preSendErrors); // the same rule KEEP applies to the other rows of the order (K-4.1)
    if (!c2.ok) return false;
    await this.finish(t, actor, row.id, { status: 'FAILED_FINAL', errorCode: 'STALE_AFTER_FAILURE', at: new Date(this.clock.now()) });
    await this.audit.record(t, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: 'shipping.retry_closed_stale',
      entityType: 'carrier_result',
      entityId: row.id,
      data: { approvalItemId, orderId: row.orderId, reason, basis: c2.basis },
    });
    return true;
  }

  /**
   * O-08 for a whole version: "retry failed" was refused before any item was looked at, because the version is no longer the
   * current one or its approval was invalidated (neither can change back). Its failed rows are closed here by the same rules
   * (C-1, C-2); otherwise their orders could be neither sent nor approved again. Nothing is sent. Locks as in Round 27: all
   * orders by ascending id, then all rows by ascending id. The recheck makes a new version where the current one has not been
   * sent yet. It runs even when nothing was closed: that makes good one that was lost when an earlier call died after its commit.
   */
  async closeFailedOf(actor: Actor, versionId: string, reason: 'VERSION_NOT_CURRENT' | 'APPROVAL_INVALIDATED'): Promise<void> {
    const orderId = await this.tx.inTenant(actor, async (t) => {
      const rows = await this.results.listForVersion(t, versionId);
      const failed = rows.filter((r) => r.status === 'FAILED_RETRYABLE');
      for (const id of failed.map((r) => r.orderId).sort()) await this.gate.lockOrderShared(t, id);
      const locked: CarrierResultRow[] = [];
      for (const r of failed.sort((a, b) => (a.id < b.id ? -1 : 1))) {
        if ((await this.holds.get(t, r.orderId))?.state === 'OPEN') continue; // the hold decides first
        if (await this.results.openChangeRequest(t, r.orderId)) continue; // 11.E-B8: the order stays locked while a request about it is open
        const row = await this.results.get(t, r.id, true);
        if (row) locked.push(row);
      }
      for (const row of locked) await this.closeFailedRetry(t, actor, row, await preSendErrorsOf(t, row, this.accounts, this.adapters), row.approvalItemId, reason);
      return rows[0]?.orderId; // every order of a version is of the same livestream, so one recheck covers them all
    });
    if (orderId) await this.recheck(actor, orderId, 'checked again after a refused retry of an older version');
  }

  /**
   * 11.E-B3: an approved change of an order whose last sending failed ends that failed row, by the same rules (C-1, C-2). False when it is
   * not certain (any more) that nothing is at the carrier. Part of the approval: the caller holds the lock of the order and has read its
   * hold. The version that comes next needs its own approval.
   */
  async closeForChange(t: Tx, actor: Actor, resultId: string): Promise<boolean> {
    const row = await this.results.get(t, resultId, true);
    return row !== undefined && this.closeFailedRetry(t, actor, row, await preSendErrorsOf(t, row, this.accounts, this.adapters), row.approvalItemId, 'CHANGE_REQUEST_APPROVED');
  }

  /** A version made by this is the system's: whoever sent or retried may still approve it (SoD-2). */
  private recheck(actor: Actor, orderId: string, cause: string): Promise<unknown> {
    return this.markStale.execute({ tenantId: actor.tenantId, userId: null }, { orderId }, cause);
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
