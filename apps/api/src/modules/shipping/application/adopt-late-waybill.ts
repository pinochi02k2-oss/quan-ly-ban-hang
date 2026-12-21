import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { FileStore } from '../../exports/application/ports';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { StepUpVerifier } from '../../identity/application/use-cases/step-up';
import { Outbox } from '../../outbox/application/outbox.port';
import { clientOrderCode, type CarrierLookupResult } from '../domain/carrier';
import { HOLD_RESOLVER_ROLE, holdResolverRoleRefusal } from '../domain/hold-resolution';
import { KEEP_LATE_WAYBILL, NOT_MOVING, codNeedsAcknowledgement, sameWaybill, unsettled, type CodAcceptedSource, type EvidenceGrade, type KeepRefusal } from '../domain/late-waybill';
import { EVIDENCE_MAX_BYTES, EVIDENCE_TYPES, evidenceMatchesType, type EvidenceType, type ResolverRefusal } from '../domain/resolution';
import { FileBStartRepository } from './file-b-start-ports';
import { AdoptionRefusedByDatabase, LateWaybillRepository } from './late-waybill-ports';
import { OrderHoldRepository } from './order-hold-ports';
import { CarrierAdapters, CarrierResultRepository, ShippingAccountRepository, type CarrierResultRow } from './ports';
import { ShipmentRepository } from './shipment-ports';

export interface AdoptLateWaybillInput {
  challengeId: string;
  code: string;
  /** The FAILED_FINAL row W1 was created for (its client code). */
  sourceResultId: string;
  carrierCode: string;
  waybill: string;
  reason: string;
  evidence: { contentType: EvidenceType; base64: string };
  /** The COD the carrier shows it accepted for W1, as a decimal string of whole đồng; taken only without a carrier lookup (K-6). */
  codAccepted?: string;
  /** K-4.4: every other waybill of the order, attested cancelled at the carrier (the evidence file shows it). */
  attestedCancelled: { carrierCode: string; waybill: string }[];
  /** K-6: the resolver acknowledges a live COD that differs from the snapshot, cannot be computed, or meets PAYMENT_REVIEW_REQUIRED. */
  acknowledgeCodChange: boolean;
}

export interface LateWaybillKept {
  orderId: string;
  holdId: string;
  caseNo: number;
  decision: typeof KEEP_LATE_WAYBILL;
  state: 'RESOLVED';
  adoptionId: string;
  shipmentId: string;
  evidenceGrade: EvidenceGrade;
  /** False unless a carrier lookup found W1 (K-5: an OPERATOR_STATEMENT is shown as unverified). */
  evidenceVerified: boolean;
  codSent: string;
  codAccepted: string;
  codAcceptedSource: CodAcceptedSource;
  codAcceptedVerified: boolean;
  exceptionCode: 'CARRIER_COD_MISMATCH' | null;
  codChangeAcknowledged: boolean;
  /** Q11: the source row's absence had been verified (E-1 … E-5); recorded as an incident against the adapter's E-4 declaration. */
  absenceIncident: boolean;
}

type Refusal = ResolverRefusal | KeepRefusal;

/** The refusal a database rule of 0055 is answered with (the code checks normally refuse first; this is the backstop's answer). */
const DATABASE_RULE: Record<AdoptionRefusedByDatabase['rule'], Refusal> = {
  'K-3': 'SEPARATION_OF_DUTIES',
  'K-4.1': 'OTHER_ROW_UNSETTLED',
  'K-4.2': 'SOURCE_NEVER_SENT',
  'K-4.3': 'WAYBILL_NOT_REPORTED',
  'K-4.4': 'OTHER_WAYBILL_NOT_ATTESTED',
  'K-4.5': 'OTHER_PARCEL_MOVING',
  'K-4.6': 'WAYBILL_IN_USE',
  'K-4.7': 'ADOPTION_EXISTS',
};

const FORBIDDEN: ReadonlySet<Refusal> = new Set<Refusal>(['OPERATOR_NOT_ALLOWED', 'RESOLVER_ROLE_MISSING', 'RESOLVER_NOT_ELIGIBLE', 'SEPARATION_OF_DUTIES']);

/** Thrown inside the action's transaction so that it rolls back (the TOTP step is not consumed); audited after. */
class KeepRefused extends Error {
  constructor(
    readonly reason: Refusal,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(reason);
  }
}

/** What a carrier lookup by the source row's client code said, taken before the action's transaction (no call inside one). */
type Lookup = { kind: 'NONE' } | { kind: 'FOUND'; waybill: string; codAccepted: string } | { kind: 'OTHER'; answer: 'ABSENT' | 'UNAVAILABLE' | 'ERROR' };

/**
 * AdoptLateWaybill (ADR-016 amendment of 2026-12-21, K-1 … K-8; option B of docs/phase-11/LATE_WAYBILL_OPTIONS.md). A person with
 * `shipments.reconciliation.resolve` (role `carrier_reconciliation_resolver`) resolves an OPEN hold by keeping the late waybill W1
 * that the carrier created for a FAILED_FINAL row. No carrier row is created or changed (K-1).
 *
 * Before the transaction: the order (404 for another shop), the permission, no operator, the evidence file (H-6: PNG, JPEG or
 * PDF, 2 MB, hashed); then a carrier lookup by the source row's client code when the adapter can (K-5), outside any transaction.
 *
 * One transaction, in the lock order of Round 27: the step-up (`shipment_hold_resolve`, bound to the order); the tenant role
 * lock shared and the role rules of H-6; the order `FOR UPDATE`; the hold `FOR UPDATE`; the carrier rows of the order by id;
 * the separation of duties (A-5, H-3), with `NO_ELIGIBLE_RESOLVER` when nobody else could act (O-25); the preconditions of K-4
 * and the COD of K-6; then the evidence file, the RESOLVED event (decision `KEEP_LATE_WAYBILL`), the adoption, the shipment
 * (origin the adoption, CREATED), a `CARRIER_COD_MISMATCH` exception when `cod_accepted` differs from `cod_sent`, the hold
 * RESOLVED, the audit records and the outbox events. Shipments are read, not locked. The database re-checks K-1 … K-4 and the
 * separation of duties on the adoption insert, and refuses a commit where the event, the adoption and the resolved hold are
 * not together (0055).
 *
 * A refusal rolls back (the step not consumed) and is audited as `order.late_waybill_keep_refused` in its own transaction; the
 * hold stays OPEN. The payment ledger and the order's financial state are never written (K-6). The R-13 switch is not read:
 * the route is gated like the two hold routes (K-8, H-5), by the dedicated role that no member holds until a shop owner grants it.
 */
@Injectable()
export class AdoptLateWaybill {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly stepUp: StepUpVerifier,
    private readonly roles: FileBStartRepository,
    private readonly holds: OrderHoldRepository,
    private readonly results: CarrierResultRepository,
    private readonly shipments: ShipmentRepository,
    private readonly adoptions: LateWaybillRepository,
    private readonly accounts: ShippingAccountRepository,
    private readonly adapters: CarrierAdapters,
    private readonly gate: SubmissionGate,
    private readonly files: FileStore,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  async execute(auth: AuthContext, orderId: string, input: AdoptLateWaybillInput): Promise<LateWaybillKept> {
    if (!(await this.tx.inTenant(auth, (t) => this.holds.orderExists(t, orderId)))) throw notFound();
    if (!auth.permissions.has('shipments.reconciliation.resolve')) throw forbidden();
    if (auth.actor.kind === 'operator') return this.refuse(auth, orderId, new KeepRefused('OPERATOR_NOT_ALLOWED'));
    const bytes = Buffer.from(input.evidence.base64, 'base64');
    if (bytes.length === 0 || bytes.length > EVIDENCE_MAX_BYTES) throw invalid('EVIDENCE_SIZE', { maxBytes: EVIDENCE_MAX_BYTES });
    if (!evidenceMatchesType(bytes, input.evidence.contentType)) throw invalid('EVIDENCE_TYPE_MISMATCH', { contentType: input.evidence.contentType });
    const sha = createHash('sha256').update(bytes).digest('hex');
    const w1 = { carrierCode: input.carrierCode, waybill: input.waybill };
    const lookup = await this.lookUp(auth, orderId, input.sourceResultId);
    try {
      return await this.stepUp.run(auth, { action: 'shipment_hold_resolve', targetType: 'order', targetId: orderId, challengeId: input.challengeId, code: input.code }, async (t, proof) => {
        await this.roles.lockRolesShared(t, auth.tenantId);
        const roleRefusal = holdResolverRoleRefusal(await this.roles.rolesOf(t, auth.membershipId));
        if (roleRefusal) throw new KeepRefused(roleRefusal);

        if (!(await this.gate.lockOrderExclusive(t, orderId))) throw notFound();
        const hold = await this.holds.get(t, orderId, 'UPDATE');
        if (!hold || hold.state !== 'OPEN') throw conflict('HOLD_NOT_OPEN', { state: hold?.state ?? 'CLEAR' });
        const rows = await this.results.forOrderLocked(t, orderId);
        const sod = await this.holds.sodRefusal(t, hold, auth.userId);
        if (sod) {
          const other = await this.holds.anotherEligibleResolver(t, hold, auth.userId);
          throw new KeepRefused(other ? 'SEPARATION_OF_DUTIES' : 'NO_ELIGIBLE_RESOLVER', { rule: sod });
        }

        // K-4.7: one adoption per order.
        const existing = await this.results.adoptionOfOrder(t, orderId);
        if (existing) throw new KeepRefused('ADOPTION_EXISTS', { adoptionId: existing.id });
        // K-1: the source row is a FAILED_FINAL row of this order without a waybill, of the carrier named.
        const source = rows.find((r) => r.id === input.sourceResultId);
        if (!source || source.status !== 'FAILED_FINAL' || source.waybill !== null || source.carrierCode !== input.carrierCode || source.shippingAccountId === null)
          throw new KeepRefused('SOURCE_NOT_ADOPTABLE', { sourceResultId: input.sourceResultId, status: source?.status ?? null });
        // K-5: a lookup finding another waybill refuses; finding W1 grades the evidence CARRIER_LOOKUP.
        if (lookup.kind === 'FOUND' && lookup.waybill !== input.waybill) throw new KeepRefused('LATE_WAYBILL_MISMATCH', { carrierWaybill: lookup.waybill });
        const grade: EvidenceGrade = lookup.kind === 'FOUND' ? 'CARRIER_LOOKUP' : 'OPERATOR_STATEMENT';
        // K-4.2: the source row may really have reached the carrier.
        if (source.uncertainAt === null && grade !== 'CARRIER_LOOKUP') throw new KeepRefused('SOURCE_NEVER_SENT', { sourceResultId: source.id });
        // K-4.3 and K-4.6.
        if (!(await this.adoptions.reportedInCase(t, hold.id, hold.caseNo, w1))) throw new KeepRefused('WAYBILL_NOT_REPORTED', { caseNo: hold.caseNo });
        if ((await this.results.waybillInUse(t, w1.carrierCode, w1.waybill)) || (await this.shipments.byWaybill(t, w1.carrierCode, w1.waybill))) throw new KeepRefused('WAYBILL_IN_USE');
        // K-4.1: no other row unsettled (C-2 for FAILED_RETRYABLE, with each row's adapter declaration).
        const others = rows.filter((r) => r.id !== source.id);
        const open = [];
        for (const r of others) if (unsettled(r, await this.preSendErrors(t, r))) open.push({ resultId: r.id, status: r.status });
        if (open.length > 0) throw new KeepRefused('OTHER_ROW_UNSETTLED', { rows: open });
        // K-4.4: every other waybill attested cancelled; a SUCCEEDED row has its shipment. K-4.5: no other parcel moving.
        const shipments = await this.shipments.forOrder(t, orderId);
        const attested = (w: { carrierCode: string; waybill: string }) => input.attestedCancelled.some((a) => sameWaybill(a, w));
        const notAttested = [...others.flatMap((r) => (r.waybill === null ? [] : [{ carrierCode: r.carrierCode, waybill: r.waybill }])), ...shipments.map((s) => ({ carrierCode: s.carrierCode, waybill: s.waybill }))].filter((w) => !attested(w));
        if (notAttested.length > 0) throw new KeepRefused('OTHER_WAYBILL_NOT_ATTESTED', { waybills: notAttested });
        const pending = others.filter((r) => r.status === 'SUCCEEDED' && !shipments.some((s) => s.resultId === r.id));
        if (pending.length > 0) throw new KeepRefused('SHIPMENT_PENDING', { resultIds: pending.map((r) => r.id) });
        const moving = shipments.filter((s) => !NOT_MOVING.includes(s.status));
        if (moving.length > 0) throw new KeepRefused('OTHER_PARCEL_MOVING', { shipments: moving.map((s) => ({ shipmentId: s.id, status: s.status })) });

        // K-6: the live COD against the frozen snapshot, a string comparison only; the ledger is never written.
        const live = await this.gate.liveMoney(t, auth, orderId);
        const needsAck = codNeedsAcknowledgement(source.codSent, live);
        if (needsAck && !input.acknowledgeCodChange)
          throw new KeepRefused('COD_CHANGED_SINCE_SUBMISSION', { codSent: source.codSent, liveFinalCod: live?.finalCod ?? null, paymentStatus: live?.paymentStatus ?? null });
        const codAcceptedSource: CodAcceptedSource = lookup.kind === 'FOUND' ? 'CARRIER_LOOKUP' : input.codAccepted !== undefined ? 'OPERATOR_EVIDENCE' : 'COD_SENT_DEFAULT';
        const codAccepted = lookup.kind === 'FOUND' ? lookup.codAccepted : (input.codAccepted ?? source.codSent);
        const mismatch = codAccepted !== source.codSent;
        const incident = source.absenceVerifiedAt !== null;

        const key = `t/${auth.tenantId}/order-holds/${hold.id}/${hold.caseNo}-${sha}.${EVIDENCE_TYPES[input.evidence.contentType]}`;
        await this.files.put(t, auth.tenantId, key, bytes);
        const eventId = await this.holds.addEvent(t, {
          tenantId: auth.tenantId,
          holdId: hold.id,
          caseNo: hold.caseNo,
          kind: 'RESOLVED',
          actorUserId: auth.userId,
          reason: input.reason,
          detail: {
            decision: KEEP_LATE_WAYBILL,
            evidenceSha256: sha,
            stepUpStep: proof.step,
            sourceResultId: source.id,
            kept: w1,
            evidenceGrade: grade,
            evidenceVerified: grade === 'CARRIER_LOOKUP',
            codAccepted,
            codAcceptedSource,
            codAcceptedVerified: codAcceptedSource === 'CARRIER_LOOKUP',
            attestedCancelled: input.attestedCancelled,
            cancellationIsAttestation: true,
          },
          evidenceStorageKey: key,
        });
        const adoptionId = await this.adoptions.insert(t, {
          tenantId: auth.tenantId,
          orderId,
          holdId: hold.id,
          caseNo: hold.caseNo,
          resolvedEventId: eventId,
          sourceResultId: source.id,
          sourceAttempts: source.attempts,
          sourceLastSentAt: source.lastSentAt,
          sourceUncertainAt: source.uncertainAt,
          sourceAbsenceVerifiedAt: source.absenceVerifiedAt,
          versionId: source.versionId,
          exportItemId: source.exportItemId,
          shippingAccountId: source.shippingAccountId,
          carrierCode: source.carrierCode,
          waybill: w1.waybill,
          codSent: source.codSent,
          codAccepted,
          codAcceptedSource,
          liveFinalCod: live?.finalCod ?? null,
          paymentReviewRequired: live?.paymentStatus === 'PAYMENT_REVIEW_REQUIRED',
          codChangeAcknowledged: needsAck,
          evidenceGrade: grade,
          evidenceStorageKey: key,
          evidenceSha256: sha,
          attestedCancelled: input.attestedCancelled,
          reason: input.reason,
          resolvedBy: auth.userId,
          isSimulated: source.isSimulated,
        });
        const shipmentId = await this.shipments.insertAdopted(t, {
          tenantId: auth.tenantId,
          adoptionId,
          versionId: source.versionId,
          exportItemId: source.exportItemId,
          orderId,
          shippingAccountId: source.shippingAccountId,
          carrierCode: source.carrierCode,
          waybill: w1.waybill,
          codAmount: codAccepted,
          isSimulated: source.isSimulated,
        });
        if (mismatch) await this.shipments.openException(t, { tenantId: auth.tenantId, shipmentId, kind: 'CARRIER_COD_MISMATCH', detail: { codSent: source.codSent, codAccepted, codAcceptedSource }, dedupeKey: 'COD_MISMATCH' });
        const resolved = await this.holds.resolve(t, hold, auth.userId);

        const kept = { holdId: hold.id, caseNo: hold.caseNo, adoptionId, shipmentId, sourceResultId: source.id, carrierCode: w1.carrierCode, waybill: w1.waybill };
        await this.audit.record(t, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'order.hold_resolved',
          entityType: 'order',
          entityId: orderId,
          data: { holdId: hold.id, caseNo: hold.caseNo, decision: KEEP_LATE_WAYBILL, evidenceSha256: sha, stepUp: proof },
        });
        await this.audit.record(t, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'order.late_waybill_kept',
          entityType: 'order',
          entityId: orderId,
          data: {
            ...kept,
            sourceAttempts: source.attempts,
            sourceLastSentAt: source.lastSentAt?.toISOString() ?? null,
            evidenceGrade: grade,
            evidenceVerified: grade === 'CARRIER_LOOKUP',
            lookup: lookup.kind === 'OTHER' ? lookup.answer : lookup.kind,
            codSent: source.codSent,
            codAccepted,
            codAcceptedSource,
            codAcceptedVerified: codAcceptedSource === 'CARRIER_LOOKUP',
            exceptionCode: mismatch ? 'CARRIER_COD_MISMATCH' : null,
            liveFinalCod: live?.finalCod ?? null,
            paymentStatus: live?.paymentStatus ?? null,
            codChangeAcknowledged: needsAck,
            attestedCancelled: input.attestedCancelled,
            cancellationIsAttestation: true,
          },
        });
        await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'shipment.created', entityType: 'shipment', entityId: shipmentId, data: { waybill: w1.waybill, carrier: w1.carrierCode, codAmount: codAccepted, origin: 'LATE_WAYBILL_ADOPTION', adoptionId } });
        if (incident) {
          const data = { sourceResultId: source.id, carrierCode: source.carrierCode, absenceVerifiedAt: source.absenceVerifiedAt!.toISOString(), adoptionId, evidenceGrade: grade };
          await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'carrier.absence_declaration_incident', entityType: 'carrier_result', entityId: source.id, data });
          await this.outbox.enqueue(t, auth.tenantId, 'carrier.absence_declaration_incident', { orderId, ...data });
        }
        await this.outbox.enqueue(t, auth.tenantId, 'order.hold_resolved', { orderId, holdId: hold.id, caseNo: hold.caseNo, decision: KEEP_LATE_WAYBILL });
        // N-2 (K-6): the consumer runs the post-submission COD check for the order, which opens POST_SUBMISSION_FINANCIAL_CHANGE on the
        // kept shipment when the live COD differs from what the carrier collects; the sweep after a policy change covers adopted orders too.
        await this.outbox.enqueue(t, auth.tenantId, 'order.late_waybill_kept', { orderId, adoptionId, shipmentId, codChangeAcknowledged: needsAck });
        return {
          orderId,
          holdId: resolved.id,
          caseNo: resolved.caseNo,
          decision: KEEP_LATE_WAYBILL,
          state: 'RESOLVED' as const,
          adoptionId,
          shipmentId,
          evidenceGrade: grade,
          evidenceVerified: grade === 'CARRIER_LOOKUP',
          codSent: source.codSent,
          codAccepted,
          codAcceptedSource,
          codAcceptedVerified: codAcceptedSource === 'CARRIER_LOOKUP',
          exceptionCode: mismatch ? ('CARRIER_COD_MISMATCH' as const) : null,
          codChangeAcknowledged: needsAck,
          absenceIncident: incident,
        };
      });
    } catch (e) {
      if (e instanceof KeepRefused) return this.refuse(auth, orderId, e);
      if (e instanceof AdoptionRefusedByDatabase) return this.refuse(auth, orderId, new KeepRefused(DATABASE_RULE[e.rule], { detectedBy: 'DATABASE', rule: e.rule }));
      throw e;
    }
  }

  /**
   * K-5: looks W1 up by the source row's client code when the row is a FAILED_FINAL row of this order with an account whose
   * adapter can, outside any transaction. A lookup that throws or is unavailable leaves the grade at OPERATOR_STATEMENT.
   */
  private async lookUp(auth: AuthContext, orderId: string, sourceResultId: string): Promise<Lookup> {
    const pre = await this.tx.inTenant(auth, async (t) => {
      const r = await this.results.get(t, sourceResultId);
      if (!r || r.orderId !== orderId || r.status !== 'FAILED_FINAL' || r.shippingAccountId === null) return undefined;
      const account = await this.accounts.get(t, r.shippingAccountId);
      return account ? { r, account } : undefined;
    });
    if (!pre) return { kind: 'NONE' };
    const adapter = this.adapters.for(pre.account);
    if (!adapter || !adapter.capabilities.lookupByClientCode) return { kind: 'NONE' };
    let found: CarrierLookupResult;
    try {
      found = await adapter.findByClientCode({ tenantId: auth.tenantId, account: pre.account }, clientOrderCode(auth.tenantId, pre.r.exportItemId));
    } catch {
      return { kind: 'OTHER', answer: 'ERROR' };
    }
    return found.kind === 'FOUND' ? { kind: 'FOUND', waybill: found.ref.waybill, codAccepted: found.codAccepted } : { kind: 'OTHER', answer: found.kind };
  }

  /** The pre-send errors the row's adapter declares (W-1); none when the row has no account or no adapter. */
  private async preSendErrors(t: Tx, r: CarrierResultRow): Promise<readonly string[]> {
    if (r.shippingAccountId === null) return [];
    const account = await this.accounts.get(t, r.shippingAccountId);
    return (account && this.adapters.for(account)?.capabilities.preSendErrors) ?? [];
  }

  private async refuse(auth: AuthContext, orderId: string, r: KeepRefused): Promise<never> {
    await this.tx.inTenant(auth, (t) =>
      this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'order.late_waybill_keep_refused',
        entityType: 'order',
        entityId: orderId,
        data: { reason: r.reason, actorKind: auth.actor.kind, requiredRole: HOLD_RESOLVER_ROLE, ...r.detail },
      }),
    );
    throw FORBIDDEN.has(r.reason) ? forbidden(r.reason) : conflict(r.reason, r.detail);
  }
}
