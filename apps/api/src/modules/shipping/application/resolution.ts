import { createHash } from 'node:crypto';
import { Injectable, Logger } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { Clock } from '../../../shared/application/clock';
import { AppError, conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { FileStore } from '../../exports/application/ports';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { StepUpVerifier } from '../../identity/application/use-cases/step-up';
import { Outbox } from '../../outbox/application/outbox.port';
import { EVIDENCE_MAX_BYTES, EVIDENCE_TYPES, evidenceMatchesType, resolverRoleRefusal, type EvidenceType, type ResolverRefusal } from '../domain/resolution';
import { FileBStartRepository } from './file-b-start-ports';
import { CarrierAdapters, CarrierResultRepository, ShippingAccountRepository } from './ports';
import { ResolutionRepository } from './resolution-ports';

/** X-6: the only statuses a person resolves (and requests a resolution for). */
const RESOLVABLE = new Set(['MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING']);

export interface RequestOpened {
  requestId: string;
  resultId: string;
  status: 'OPEN';
}

/**
 * Opens a reconciliation request for a carrier row in MANUAL_RECONCILIATION or MANUAL_SUBMITTING (ADR-016 §3.5 O-13
 * two-step flow, X-6; founder decision 11.B.9 Q4; Phase 11 step 11.B.9b). By a holder of `shipments.dispatch`, never an
 * operator, as themselves; at most one open request per row. The person who opens it never resolves it.
 */
@Injectable()
export class OpenReconciliationRequest {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly results: CarrierResultRepository,
    private readonly resolutions: ResolutionRepository,
    private readonly audit: AuditLog,
  ) {}

  async execute(auth: AuthContext, resultId: string, reason: string): Promise<RequestOpened> {
    if (!auth.permissions.has('shipments.dispatch')) throw forbidden();
    if (auth.actor.kind === 'operator') throw forbidden('OPERATOR_NOT_ALLOWED'); // O-19
    return this.tx.inTenant(auth, async (t) => {
      const row = await this.results.get(t, resultId, true);
      if (!row) throw notFound();
      if (!RESOLVABLE.has(row.status)) throw conflict('RESULT_NOT_RESOLVABLE', { status: row.status });
      const open = await this.resolutions.openRequestOf(t, resultId);
      if (open) throw conflict('REQUEST_ALREADY_OPEN', { requestId: open.id });
      const requestId = await this.resolutions.insertRequest(t, { tenantId: auth.tenantId, resultId, requestedBy: auth.userId, reason });
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'carrier.reconciliation_requested', entityType: 'carrier_result', entityId: resultId, data: { by: 'USER', requestId, reason } });
      return { requestId, resultId, status: 'OPEN' as const };
    });
  }
}

export interface ResolveInput {
  requestId: string;
  challengeId: string;
  code: string;
  outcome: 'FOUND' | 'CONFIRMED_ABSENT';
  waybill?: string;
  codAccepted?: string;
  reason: string;
  evidence: { contentType: EvidenceType; base64: string };
}

export interface OutcomeResolved {
  resultId: string;
  resolutionId: string;
  requestId: string;
  outcome: 'FOUND' | 'CONFIRMED_ABSENT';
  status: 'SUCCEEDED' | 'FAILED_FINAL';
}

const REFUSAL_STATUS: Record<ResolverRefusal, 'forbidden' | 'conflict'> = {
  OPERATOR_NOT_ALLOWED: 'forbidden',
  RESOLVER_ROLE_MISSING: 'forbidden',
  ROLE_CONFLICT: 'conflict',
  RESOLVER_NOT_ELIGIBLE: 'forbidden',
  SEPARATION_OF_DUTIES: 'forbidden',
  NO_ELIGIBLE_RESOLVER: 'conflict',
};

/** Thrown inside the action's transaction so that it rolls back (the TOTP step is not consumed); audited after. */
class ResolverRefused extends Error {
  constructor(
    readonly reason: ResolverRefusal,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(reason);
  }
}

/**
 * ResolveCarrierOutcome (ADR-016 §3.5 R-13 MR2, O-13, O-17, O-21, O-25, X-6, W-2; amendment of 2026-12-07 A-5;
 * founder decisions 11.B.9 Q3, Q5; Phase 11 step 11.B.9b). A person with `carrier.reconciliation.resolve` (the role
 * `carrier_outcome_resolver`) answers an open request for a row in MANUAL_RECONCILIATION or MANUAL_SUBMITTING:
 * FOUND (waybill and COD accepted) → SUCCEEDED and a shipment; CONFIRMED_ABSENT → FAILED_FINAL with
 * `absence_verified_at`, only for an API row whose adapter carries a verified E-4 declaration (Q3; never a File B
 * placeholder, W-2). One transaction, in the lock order of Round 27:
 * 1. the step-up (`carrier_outcome_resolve`; a wrong code commits its failure, then 401);
 * 2. the tenant role lock, shared (O-21): the resolver role, no other carrier role, `shop_owner` or `shop_manager`;
 * 3. the version, the carrier row, then the request; the separation of duties (O-13, A-5), with `NO_ELIGIBLE_RESOLVER` when nobody
 *    else could resolve either (O-25: the row stays, nothing is unlocked);
 * 4. the evidence file, the resolution, the row, the request; the version when its last item is now settled; audit.
 * A refusal of steps 2–3 rolls back (the step not consumed) and is audited as `carrier.resolution_refused` in its own
 * transaction. The permission is checked after the row is found, so another shop's id is 404 for anyone.
 */
@Injectable()
export class ResolveCarrierOutcome {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly stepUp: StepUpVerifier,
    private readonly roles: FileBStartRepository,
    private readonly results: CarrierResultRepository,
    private readonly resolutions: ResolutionRepository,
    private readonly accounts: ShippingAccountRepository,
    private readonly adapters: CarrierAdapters,
    private readonly gate: SubmissionGate,
    private readonly files: FileStore,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
    private readonly clock: Clock,
  ) {}

  async execute(auth: AuthContext, resultId: string, input: ResolveInput): Promise<OutcomeResolved> {
    if (!(await this.tx.inTenant(auth, async (t) => (await this.results.get(t, resultId)) !== undefined))) throw notFound();
    if (!auth.permissions.has('carrier.reconciliation.resolve')) throw forbidden();
    if (auth.actor.kind === 'operator') return this.refuse(auth, resultId, new ResolverRefused('OPERATOR_NOT_ALLOWED'));
    const bytes = Buffer.from(input.evidence.base64, 'base64');
    if (bytes.length === 0 || bytes.length > EVIDENCE_MAX_BYTES) throw invalid('EVIDENCE_SIZE', { maxBytes: EVIDENCE_MAX_BYTES });
    if (!evidenceMatchesType(bytes, input.evidence.contentType)) throw invalid('EVIDENCE_TYPE_MISMATCH', { contentType: input.evidence.contentType });
    if (input.outcome === 'FOUND' && (!input.waybill || input.codAccepted === undefined)) throw invalid('FOUND_NEEDS_WAYBILL_AND_COD');
    if (input.outcome === 'CONFIRMED_ABSENT' && (input.waybill !== undefined || input.codAccepted !== undefined)) throw invalid('ABSENT_HAS_NO_WAYBILL');
    const sha = createHash('sha256').update(bytes).digest('hex');
    try {
      return await this.stepUp.run(auth, { action: 'carrier_outcome_resolve', targetType: 'carrier_result', targetId: resultId, challengeId: input.challengeId, code: input.code }, async (t, proof) => {
        await this.roles.lockRolesShared(t, auth.tenantId);
        const roleRefusal = resolverRoleRefusal(await this.roles.rolesOf(t, auth.membershipId));
        if (roleRefusal) throw new ResolverRefused(roleRefusal);

        // The version first, then the row: the order of the File B import (version, then its placeholders), so the two
        // never wait on each other in a cycle.
        const unlocked = await this.results.get(t, resultId);
        if (!unlocked) throw notFound();
        const version = await this.gate.versionState(t, unlocked.versionId, true);
        // OD-7 (5), O-07: a result settled after its approval stopped being effective; the shipment consumer then runs the
        // post-submission COD check, as for a late File B import.
        const late = !(version?.isCurrent && version.effective);
        const row = await this.results.get(t, resultId, true);
        if (!row) throw notFound();
        if (!RESOLVABLE.has(row.status)) throw conflict('RESULT_NOT_RESOLVABLE', { status: row.status });
        const request = await this.resolutions.getRequest(t, input.requestId, true);
        if (!request || request.resultId !== resultId || request.status !== 'OPEN') throw conflict('REQUEST_NOT_OPEN');
        const sod = await this.resolutions.sodRefusal(t, resultId, request.id, auth.userId);
        if (sod) {
          const other = await this.resolutions.anotherEligibleResolver(t, resultId, request.id, auth.userId);
          throw new ResolverRefused(other ? 'SEPARATION_OF_DUTIES' : 'NO_ELIGIBLE_RESOLVER', { rule: sod });
        }
        if (input.outcome === 'CONFIRMED_ABSENT') await this.requireAbsenceEvidence(t, row);
        if (input.outcome === 'FOUND' && (await this.results.waybillInUse(t, row.carrierCode, input.waybill!))) throw conflict('WAYBILL_IN_USE');

        const key = `t/${auth.tenantId}/carrier-resolutions/${resultId}/${sha}.${EVIDENCE_TYPES[input.evidence.contentType]}`;
        await this.files.put(t, auth.tenantId, key, bytes);
        const found = input.outcome === 'FOUND';
        const resolutionId = await this.resolutions.insertResolution(t, {
          tenantId: auth.tenantId,
          resultId,
          requestId: request.id,
          outcome: input.outcome,
          waybill: found ? input.waybill! : null,
          codAccepted: found ? input.codAccepted! : null,
          reason: input.reason,
          storageKey: key,
          sha256: sha,
          resolvedBy: auth.userId,
          step: proof.step,
        });
        const mismatch = found && input.codAccepted !== row.codSent;
        const applied = found
          ? await this.resolutions.applyResolution(t, resultId, { resolutionId, outcome: 'FOUND', waybill: input.waybill!, codAccepted: input.codAccepted!, exceptionCode: mismatch ? 'CARRIER_COD_MISMATCH' : null })
          : await this.resolutions.applyResolution(t, resultId, { resolutionId, outcome: 'CONFIRMED_ABSENT', at: new Date(this.clock.now()) });
        if (!applied) throw conflict('RESULT_NOT_RESOLVABLE');
        await this.resolutions.closeRequest(t, request.id, { resolvedBy: auth.userId, resolutionId });
        await this.settleVersion(t, auth, row.versionId);

        const payload = { resultId, versionId: row.versionId, exportItemId: row.exportItemId, status: found ? 'SUCCEEDED' : 'FAILED_FINAL', orderId: row.orderId, late };
        await this.outbox.enqueue(t, auth.tenantId, found ? 'carrier.item_succeeded' : 'carrier.item_failed', payload);
        if (mismatch) await this.outbox.enqueue(t, auth.tenantId, 'carrier.cod_mismatch', { ...payload, codSent: row.codSent, codAccepted: input.codAccepted });
        await this.audit.record(t, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'carrier.outcome_resolved',
          entityType: 'carrier_result',
          entityId: resultId,
          data: { resolutionId, requestId: request.id, outcome: input.outcome, from: row.status, waybill: found ? input.waybill : null, evidenceSha256: sha, stepUp: proof },
        });
        return { resultId, resolutionId, requestId: request.id, outcome: input.outcome, status: found ? ('SUCCEEDED' as const) : ('FAILED_FINAL' as const) };
      });
    } catch (e) {
      if (e instanceof ResolverRefused) return this.refuse(auth, resultId, e);
      // The same waybill written by a concurrent resolution of another row: the unique index decides (not a 500).
      const pg = e as { code?: string; constraint?: string };
      if (pg.code === '23505' && pg.constraint === 'carrier_batch_results_waybill') throw conflict('WAYBILL_IN_USE');
      throw e;
    }
  }

  /**
   * Q3, W-2, E-1 … E-5: a person records ABSENT only for an API row (E-1, E-2, E-5 hold by construction, as in 11.B.8a)
   * whose adapter carries a verified E-4 declaration whose visibility delay has passed since the last send, and which
   * the carrier never said it holds (E-3: no DUPLICATE_CLIENT_ORDER_CODE answer). Otherwise the case stays manual.
   */
  private async requireAbsenceEvidence(t: Tx, row: { source: string; shippingAccountId: string | null; duplicateCodeSeenAt: Date | null; lastSentAt: Date | null }): Promise<void> {
    const account = row.source === 'API' && row.shippingAccountId ? await this.accounts.get(t, row.shippingAccountId) : undefined;
    const proof = account ? this.adapters.for(account)?.capabilities.absenceProof : undefined;
    const delayPassed = proof !== undefined && proof !== null && (proof.visibilityDelayMs === 0 || (row.lastSentAt !== null && this.clock.now() - row.lastSentAt.getTime() >= proof.visibilityDelayMs));
    if (!delayPassed || row.duplicateCodeSeenAt !== null) throw conflict('ABSENCE_EVIDENCE_INSUFFICIENT');
  }

  /**
   * The version, once the row is settled: a PARTIALLY_SUBMITTED version is SUBMITTED when every approved item has
   * SUCCEEDED (OD-5); a current FILE_B version in SUBMITTING is SUBMITTED when no placeholder is left (as the import
   * does, 11.B.7). Nothing else changes.
   */
  private async settleVersion(t: Tx, auth: AuthContext, versionId: string): Promise<void> {
    const rows = await this.results.listForVersion(t, versionId);
    const succeeded = new Set(rows.filter((r) => r.status === 'SUCCEEDED').map((r) => r.approvalItemId));
    if (await this.gate.completeIfAllSucceeded(t, { tenantId: auth.tenantId, userId: auth.userId }, versionId, succeeded, 'the last open item was resolved by a person (ResolveCarrierOutcome)')) {
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'shipping.version_completed', entityType: 'export_version', entityId: versionId, data: { by: 'RESOLUTION' } });
      return;
    }
    const state = await this.gate.versionState(t, versionId, true);
    if (state?.isCurrent && state.status === 'SUBMITTING' && state.channel === 'FILE_B' && !rows.some((r) => r.status === 'MANUAL_SUBMITTING'))
      await this.gate.finishSubmission(t, { tenantId: auth.tenantId, userId: auth.userId }, versionId, rows.every((r) => r.status === 'SUCCEEDED') ? 'SUBMITTED' : 'PARTIALLY_SUBMITTED', 'the last File B placeholder was resolved');
  }

  /** The refusal is audited in its own transaction (the action's transaction wrote nothing), then thrown. */
  private async refuse(auth: AuthContext, resultId: string, r: ResolverRefused): Promise<never> {
    await this.tx.inTenant(auth, (t) =>
      this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'carrier.resolution_refused',
        entityType: 'carrier_result',
        entityId: resultId,
        data: { reason: r.reason, actorKind: auth.actor.kind, ...r.detail },
      }),
    );
    throw REFUSAL_STATUS[r.reason] === 'forbidden' ? forbidden(r.reason) : new AppError('CONFLICT', r.reason);
  }
}

export interface ResolutionStatus {
  resultId: string;
  status: string;
  openRequest: { id: string; requestedBy: string | null; reason: string; createdAt: Date } | null;
  /**
   * ONE-30, O-25: the row is manual (MANUAL_RECONCILIATION or MANUAL_SUBMITTING) and nobody could resolve it now: no active
   * member with the resolver role, a base role and TOTP is outside the persons the separation of duties excludes. Nothing is
   * retried, resent or unlocked; the case waits for someone independent.
   */
  awaitingIndependentResolver: boolean;
}

/**
 * The state of a manual carrier row's resolution (ADR-016 §3.5 O-25: "the case is shown as AWAITING_INDEPENDENT_RESOLVER
 * and logged as a known operational limit"; Phase 11 step 13a). Read only, no lock. The permission `shipments.dispatch`
 * is checked after the row is found, so another shop's id is 404 for anyone. It returns no evidence and no storage key.
 */
@Injectable()
export class ReadResolutionStatus {
  private readonly log = new Logger(ReadResolutionStatus.name);
  /** A waiting case is logged at most once per ten minutes per row and process: a screen that polls must not flood the log. */
  private readonly lastLogged = new Map<string, number>();

  constructor(
    private readonly tx: TransactionRunner,
    private readonly results: CarrierResultRepository,
    private readonly resolutions: ResolutionRepository,
  ) {}

  async execute(auth: AuthContext, resultId: string): Promise<ResolutionStatus> {
    const view = await this.tx.inTenant(auth, async (t) => {
      const row = await this.results.get(t, resultId);
      if (!row) return undefined;
      if (!auth.permissions.has('shipments.dispatch')) throw forbidden();
      const open = RESOLVABLE.has(row.status) ? await this.resolutions.openRequestOf(t, resultId) : undefined;
      const awaiting = RESOLVABLE.has(row.status) && !(await this.resolutions.anotherEligibleResolver(t, resultId, open?.id ?? null, null));
      return {
        resultId,
        status: row.status,
        openRequest: open ? { id: open.id, requestedBy: open.requestedBy, reason: open.reason, createdAt: open.createdAt } : null,
        awaitingIndependentResolver: awaiting,
      };
    });
    if (!view) throw notFound();
    if (view.awaitingIndependentResolver && this.shouldLog(resultId)) this.log.warn(`AWAITING_INDEPENDENT_RESOLVER: carrier result ${resultId} of tenant ${auth.tenantId} has no independent resolver (a known operational limit, O-25)`);
    return view;
  }

  private shouldLog(resultId: string): boolean {
    const now = Date.now();
    if (this.lastLogged.size > 1000) this.lastLogged.clear();
    const last = this.lastLogged.get(resultId);
    if (last !== undefined && now - last < 10 * 60_000) return false;
    this.lastLogged.set(resultId, now);
    return true;
  }
}
