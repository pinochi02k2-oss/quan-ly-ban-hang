import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { AppError, conflict, forbidden, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { Outbox } from '../../outbox/application/outbox.port';
import { DispatchRepository, type DispatchRow } from './dispatch-ports';
import { CarrierAdapters, CarrierResultRepository, ShippingAccountRepository, type CarrierResultRow } from './ports';
import { SubmitApprovedItem, type SubmitOutcome } from './submit-approved-item';

/** Statuses a retry of "failed items only" picks up (APR-06): never SUCCEEDED, FAILED_FINAL, MANUAL_RECONCILIATION or MANUAL_SUBMITTING;
 * since 11.B.8b (founder decision Q2) never UNKNOWN either: an unknown row is only looked up, on its own schedule. */
const RETRYABLE: readonly CarrierResultRow['status'][] = ['FAILED_RETRYABLE', 'REQUESTING'];
/** Our own limit of tries per dispatch item before the round ends (then a person may retry the failed ones). */
export const MAX_TRIES = 5;

export interface DispatchStarted {
  dispatchId: string;
  versionId: string;
  kind: DispatchRow['kind'];
  itemCount: number;
}

/** Thrown by a dispatch job that should run again later (the outbox retries it with backoff). */
export class RetryLaterError extends Error {
  constructor(readonly outcome: string) {
    super(`carrier submission not settled yet (${outcome}); retry later`);
    this.name = 'RetryLaterError';
  }
}

/**
 * Dispatches an approved version to a carrier (FR-SHP-2): the version moves to SUBMITTING and one job per
 * approved item is queued (`carrier.submit_item`). A retry dispatches only the items whose submission
 * failed retryably or is unresolved (APR-06), with the same shipping account.
 */
@Injectable()
export class DispatchVersion {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly gate: SubmissionGate,
    private readonly accounts: ShippingAccountRepository,
    private readonly adapters: CarrierAdapters,
    private readonly results: CarrierResultRepository,
    private readonly dispatches: DispatchRepository,
    private readonly submit: SubmitApprovedItem,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  initial(auth: AuthContext, versionId: string, shippingAccountId: string): Promise<DispatchStarted> {
    return this.start(auth, versionId, 'INITIAL', shippingAccountId);
  }

  /**
   * A retry that is refused because the version is no longer the current one, or its approval was invalidated, still closes the
   * failed rows that cannot be at the carrier (O-08, C-1 to C-3), so that their orders are free for the version of today.
   */
  async retryFailed(auth: AuthContext, versionId: string): Promise<DispatchStarted> {
    try {
      return await this.start(auth, versionId, 'RETRY_FAILED', null);
    } catch (err) {
      const reason = err instanceof AppError ? err.code : null;
      if (reason === 'VERSION_NOT_CURRENT' || reason === 'APPROVAL_INVALIDATED') await this.submit.closeFailedOf({ tenantId: auth.tenantId, userId: auth.userId }, versionId, reason);
      throw err;
    }
  }

  private start(auth: AuthContext, versionId: string, kind: DispatchRow['kind'], shippingAccountId: string | null): Promise<DispatchStarted> {
    if (!auth.permissions.has('shipments.dispatch')) throw forbidden();
    return this.tx.inTenant(auth, async (t) => {
      const actor = { tenantId: auth.tenantId, userId: auth.userId };
      const previous = await this.dispatches.ofVersion(t, versionId);
      const accountId = kind === 'INITIAL' ? shippingAccountId : (previous[0]?.shippingAccountId ?? null);
      const begun = await this.gate.beginSubmission(t, actor, versionId, kind);
      if (!begun.ok) throw begun.refusal === 'NOT_FOUND' ? notFound() : conflict(begun.refusal);
      // R-13 (11.B.4): the version's channel becomes API, or a File B version is refused. Nothing while R-13 is off.
      const channel = await this.gate.claimApiChannel(t, versionId);
      if (channel) throw conflict(channel);
      const account = accountId ? await this.accounts.get(t, accountId) : undefined;
      if (!account || account.status !== 'active') throw conflict('SHIPPING_ACCOUNT_UNAVAILABLE');
      if (!this.adapters.for(account)) throw conflict('CARRIER_ADAPTER_UNAVAILABLE');
      if (begun.isSimulated && !account.isSimulated) throw conflict('SIMULATED_DATA_TO_REAL_CARRIER');
      let items = begun.approvedItemIds;
      if (kind === 'RETRY_FAILED') {
        const byItem = new Map((await this.results.listForVersion(t, versionId)).map((r) => [r.approvalItemId, r]));
        items = items.filter((id) => {
          const r = byItem.get(id);
          return r !== undefined && RETRYABLE.includes(r.status) && !(r.status === 'REQUESTING' && r.leaseActive);
        });
      }
      if (items.length === 0) throw conflict('NOTHING_TO_DISPATCH');
      const d = await this.dispatches.insert(t, { tenantId: auth.tenantId, versionId, decisionId: begun.decisionId, shippingAccountId: account.id, kind, approvalItemIds: items, requestedBy: auth.userId });
      for (const i of d.items) await this.outbox.enqueue(t, auth.tenantId, 'carrier.submit_item', { dispatchId: d.id, dispatchItemId: i.id });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: kind === 'INITIAL' ? 'shipping.dispatch_started' : 'shipping.retry_started',
        entityType: 'carrier_dispatch',
        entityId: d.id,
        data: { versionId, shippingAccountId: account.id, carrier: account.carrierCode, items: items.length, simulated: account.isSimulated },
      });
      return { dispatchId: d.id, versionId, kind, itemCount: items.length };
    });
  }
}

/**
 * `carrier.submit_item` consumer: submits one dispatch item through SubmitApprovedItem. An unsettled
 * outcome (retryable failure, unknown answer, in progress) throws RetryLaterError so the outbox retries
 * it with backoff, up to MAX_TRIES; then the item is recorded as not submitted and the round can end.
 * When every item of the dispatch is done, the version becomes SUBMITTED or PARTIALLY_SUBMITTED.
 *
 * One event can be delivered twice at once (a replay, a changed queue, a job that BullMQ takes for lost). Both deliveries
 * count tries on the same item, so one can close it as IN_PROGRESS while the other still waits for the carrier. A settled
 * answer still counts (SHP-05): it replaces IN_PROGRESS while the round is open, and can complete the version afterwards.
 */
@Injectable()
export class ProcessDispatchItem {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly dispatches: DispatchRepository,
    private readonly results: CarrierResultRepository,
    private readonly submit: SubmitApprovedItem,
    private readonly gate: SubmissionGate,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  async execute(tenantId: string, dispatchItemId: string): Promise<{ outcome: string; dispatchCompleted: boolean }> {
    const pre = await this.tx.inTenant({ tenantId }, async (t) => {
      const item = await this.dispatches.item(t, dispatchItemId, true);
      if (!item) throw notFound();
      const d = await this.dispatches.get(t, item.dispatchId);
      if (!d) throw notFound();
      const done = item.status === 'DONE';
      return { done, tries: done ? item.tries : await this.dispatches.countTry(t, item.id), item, dispatch: d };
    });
    const actor = { tenantId, userId: pre.dispatch.requestedBy };
    if (pre.done) {
      // The delivery that stored the last waybill may have died before it could complete the version; this is its repeat.
      await this.tx.inTenant({ tenantId }, (t) => this.lockOpenRound(t, actor, pre.dispatch.id));
      return { outcome: pre.item.outcome ?? 'DONE', dispatchCompleted: false };
    }
    const out: SubmitOutcome = await this.submit.execute(actor, { approvalItemId: pre.item.approvalItemId, shippingAccountId: pre.dispatch.shippingAccountId });
    const outcome = out.outcome === 'REFUSED' ? `REFUSED:${out.reason}` : out.outcome;
    // NR-4 (11.B.8b): the round does not wait for an UNKNOWN item; it is looked up on its own schedule (RunDueLookups).
    const unsettled = ['FAILED_RETRYABLE', 'IN_PROGRESS', 'REQUESTING'].includes(out.outcome);
    if (unsettled && pre.tries < MAX_TRIES) throw new RetryLaterError(outcome);
    return this.tx.inTenant({ tenantId }, async (t) => {
      const d = await this.lockOpenRound(t, actor, pre.dispatch.id);
      if (!d) return { outcome, dispatchCompleted: false };
      await this.dispatches.markDone(t, pre.item.id, outcome);
      return { outcome, dispatchCompleted: await this.settle(t, actor, d) };
    });
  }

  /**
   * Locks the round and returns it while it is open. After it has ended (SHP-05) it returns null, and the version becomes
   * SUBMITTED if every approved item has a waybill by now, as after a scheduled lookup (OD-5). The ended round keeps its
   * counts, and any other version stays as it is, so a repeat is harmless.
   */
  private async lockOpenRound(t: Tx, actor: { tenantId: string; userId: string | null }, dispatchId: string): Promise<DispatchRow | null> {
    const d = await this.dispatches.get(t, dispatchId, true);
    if (!d) throw notFound();
    if (!d.completedAt) return d;
    const succeeded = new Set((await this.results.listForVersion(t, d.versionId)).filter((r) => r.status === 'SUCCEEDED').map((r) => r.approvalItemId));
    if (await this.gate.completeIfAllSucceeded(t, actor, d.versionId, succeeded, 'the last waybill came after the round had ended'))
      await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'shipping.version_completed', entityType: 'export_version', entityId: d.versionId, data: { by: 'LATE_ANSWER' } });
    return null;
  }

  /** Ends the round when every item of the dispatch is done. The caller holds the lock of the open dispatch `d`. */
  private async settle(t: Tx, actor: { tenantId: string; userId: string | null }, d: DispatchRow): Promise<boolean> {
    const dispatchId = d.id;
    const items = await this.dispatches.items(t, dispatchId);
    if (items.some((i) => i.status !== 'DONE')) return false;
    const succeeded = items.filter((i) => i.outcome === 'SUCCEEDED').length;
    await this.dispatches.complete(t, dispatchId, { succeeded, notSubmitted: items.length - succeeded });
    // The version is SUBMITTED only when every approved item of the decision has a waybill. The version is locked
    // before the results are read (11.B.8b): a scheduled lookup that finds the last unknown item either commits before
    // this read, or its completion (completeIfAllSucceeded, which takes the same lock) runs after this round ended and
    // sees PARTIALLY_SUBMITTED; never a version left PARTIALLY_SUBMITTED with every item SUCCEEDED.
    await this.gate.versionState(t, d.versionId, true);
    const approved = await this.gate.approvedItemIds(t, d.decisionId);
    const ok = new Set((await this.results.listForVersion(t, d.versionId)).filter((r) => r.status === 'SUCCEEDED').map((r) => r.approvalItemId));
    const status = approved.every((id) => ok.has(id)) ? 'SUBMITTED' : 'PARTIALLY_SUBMITTED';
    await this.gate.finishSubmission(t, actor, d.versionId, status, `${succeeded}/${items.length} submitted in this round`);
    // OD-5 (11.B.8b): unknown items are neither submitted nor counted as not sent; they are reported apart.
    const unknown = items.filter((i) => i.outcome === 'UNKNOWN_NEEDS_RECONCILIATION').length;
    await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'shipping.dispatch_completed', entityType: 'carrier_dispatch', entityId: dispatchId, data: { versionId: d.versionId, status, succeeded, notSubmitted: items.length - succeeded, unknownCount: unknown } });
    await this.outbox.enqueue(t, actor.tenantId, 'shipping.dispatch_completed', { dispatchId, versionId: d.versionId, status });
    return true;
  }
}

export interface SubmissionsView {
  dispatches: (DispatchRow & { items: { approvalItemId: string; status: string; outcome: string | null; tries: number }[] })[];
  results: CarrierResultRow[];
  /** OD-5 (11.B.8b): rows whose outcome is not known yet (looked up on their schedule); never counted as not sent. */
  unknownCount: number;
}

@Injectable()
export class ReadSubmissions {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly dispatches: DispatchRepository,
    private readonly results: CarrierResultRepository,
    private readonly gate: SubmissionGate,
  ) {}

  execute(auth: AuthContext, versionId: string): Promise<SubmissionsView> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.gate.versionExists(t, versionId))) throw notFound();
      const ds = await this.dispatches.ofVersion(t, versionId);
      const out = [];
      for (const d of ds) out.push({ ...d, items: (await this.dispatches.items(t, d.id)).map((i) => ({ approvalItemId: i.approvalItemId, status: i.status, outcome: i.outcome, tries: i.tries })) });
      const results = await this.results.listForVersion(t, versionId);
      return { dispatches: out, results, unknownCount: results.filter((r) => r.status === 'UNKNOWN_NEEDS_RECONCILIATION').length };
    });
  }
}
