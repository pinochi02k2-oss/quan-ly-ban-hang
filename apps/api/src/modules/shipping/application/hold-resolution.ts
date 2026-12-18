import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { AppError, conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { FileStore } from '../../exports/application/ports';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { StepUpVerifier } from '../../identity/application/use-cases/step-up';
import { Outbox } from '../../outbox/application/outbox.port';
import { HOLD_RESOLVER_ROLE, holdResolverRoleRefusal, type HoldDecision } from '../domain/hold-resolution';
import { EVIDENCE_MAX_BYTES, EVIDENCE_TYPES, evidenceMatchesType, type EvidenceType, type ResolverRefusal } from '../domain/resolution';
import { FileBStartRepository } from './file-b-start-ports';
import { OrderHoldRepository, type HoldEventRow, type OrderHoldRow } from './order-hold-ports';

export interface ResolveHoldInput {
  challengeId: string;
  code: string;
  decision: HoldDecision;
  reason: string;
  evidence: { contentType: EvidenceType; base64: string };
}

export interface HoldResolved {
  orderId: string;
  holdId: string;
  caseNo: number;
  decision: HoldDecision;
  state: 'RESOLVED';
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
class HoldResolutionRefused extends Error {
  constructor(
    readonly reason: ResolverRefusal,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(reason);
  }
}

/**
 * ResolveHold (ADR-016 §3.5 R-13, A-1 … A-6; amendment of 2026-12-12 H-3, H-6; docs/phase-11/HOLD_DESIGN_12A.md §6; Phase 11
 * step 12d). A person with `shipments.reconciliation.resolve` (the role `carrier_reconciliation_resolver`) releases an OPEN hold
 * with a decision, a reason and stored evidence. One transaction, in the lock order of Round 27:
 * 1. the step-up (`shipment_hold_resolve`, bound to the order; a wrong code commits its failure, then 401);
 * 2. the tenant role lock, shared (O-21): the resolver role, no other carrier role, `shop_owner` or `shop_manager`;
 * 3. the order row `FOR UPDATE` (the same lock as the opener and, against it, every submission), then the hold row;
 * 4. the separation of duties (A-5: nobody who created, requested or dispatched a carrier row of the order; H-3: nobody
 *    with an event on this case, the reporter first), with `NO_ELIGIBLE_RESOLVER` when nobody else could resolve either
 *    (O-25: the hold stays, nothing is unlocked);
 * 5. the evidence file, the RESOLVED event, the hold row (the database refuses it without the event), audit, outbox.
 * A refusal of steps 2 to 4 rolls back (the step not consumed) and is audited as `order.hold_resolution_refused` in its own
 * transaction. The permission is checked after the order is found, so another shop's id is 404 for anyone.
 * The decision does not create or change a carrier row: the order can be submitted again once the hold is RESOLVED.
 */
@Injectable()
export class ResolveHold {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly stepUp: StepUpVerifier,
    private readonly roles: FileBStartRepository,
    private readonly holds: OrderHoldRepository,
    private readonly gate: SubmissionGate,
    private readonly files: FileStore,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  async execute(auth: AuthContext, orderId: string, input: ResolveHoldInput): Promise<HoldResolved> {
    if (!(await this.tx.inTenant(auth, (t) => this.holds.orderExists(t, orderId)))) throw notFound();
    if (!auth.permissions.has('shipments.reconciliation.resolve')) throw forbidden();
    if (auth.actor.kind === 'operator') return this.refuse(auth, orderId, new HoldResolutionRefused('OPERATOR_NOT_ALLOWED'));
    const bytes = Buffer.from(input.evidence.base64, 'base64');
    if (bytes.length === 0 || bytes.length > EVIDENCE_MAX_BYTES) throw invalid('EVIDENCE_SIZE', { maxBytes: EVIDENCE_MAX_BYTES });
    if (!evidenceMatchesType(bytes, input.evidence.contentType)) throw invalid('EVIDENCE_TYPE_MISMATCH', { contentType: input.evidence.contentType });
    const sha = createHash('sha256').update(bytes).digest('hex');
    try {
      return await this.stepUp.run(auth, { action: 'shipment_hold_resolve', targetType: 'order', targetId: orderId, challengeId: input.challengeId, code: input.code }, async (t, proof) => {
        await this.roles.lockRolesShared(t, auth.tenantId);
        const roleRefusal = holdResolverRoleRefusal(await this.roles.rolesOf(t, auth.membershipId));
        if (roleRefusal) throw new HoldResolutionRefused(roleRefusal);

        if (!(await this.gate.lockOrderExclusive(t, orderId))) throw notFound();
        const hold = await this.holds.get(t, orderId, 'UPDATE');
        if (!hold || hold.state !== 'OPEN') throw conflict('HOLD_NOT_OPEN', { state: hold?.state ?? 'CLEAR' });
        const sod = await this.holds.sodRefusal(t, hold, auth.userId);
        if (sod) {
          const other = await this.holds.anotherEligibleResolver(t, hold, auth.userId);
          throw new HoldResolutionRefused(other ? 'SEPARATION_OF_DUTIES' : 'NO_ELIGIBLE_RESOLVER', { rule: sod });
        }

        const key = `t/${auth.tenantId}/order-holds/${hold.id}/${hold.caseNo}-${sha}.${EVIDENCE_TYPES[input.evidence.contentType]}`;
        await this.files.put(t, auth.tenantId, key, bytes);
        await this.holds.addEvent(t, {
          tenantId: auth.tenantId,
          holdId: hold.id,
          caseNo: hold.caseNo,
          kind: 'RESOLVED',
          actorUserId: auth.userId,
          reason: input.reason,
          detail: { decision: input.decision, evidenceSha256: sha, stepUpStep: proof.step },
          evidenceStorageKey: key,
        });
        const resolved = await this.holds.resolve(t, hold, auth.userId);
        await this.audit.record(t, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'order.hold_resolved',
          entityType: 'order',
          entityId: orderId,
          data: { holdId: hold.id, caseNo: hold.caseNo, decision: input.decision, evidenceSha256: sha, stepUp: proof },
        });
        await this.outbox.enqueue(t, auth.tenantId, 'order.hold_resolved', { orderId, holdId: hold.id, caseNo: hold.caseNo, decision: input.decision });
        return { orderId, holdId: resolved.id, caseNo: resolved.caseNo, decision: input.decision, state: 'RESOLVED' as const };
      });
    } catch (e) {
      if (e instanceof HoldResolutionRefused) return this.refuse(auth, orderId, e);
      throw e;
    }
  }

  private async refuse(auth: AuthContext, orderId: string, r: HoldResolutionRefused): Promise<never> {
    await this.tx.inTenant(auth, (t) =>
      this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'order.hold_resolution_refused',
        entityType: 'order',
        entityId: orderId,
        data: { reason: r.reason, actorKind: auth.actor.kind, requiredRole: HOLD_RESOLVER_ROLE, ...r.detail },
      }),
    );
    throw REFUSAL_STATUS[r.reason] === 'forbidden' ? forbidden(r.reason) : new AppError('CONFLICT', r.reason);
  }
}

export interface HoldView {
  orderId: string;
  holdId: string;
  state: 'OPEN' | 'RESOLVED';
  caseNo: number;
  openedAt: Date;
  resolvedAt: Date | null;
  resolvedBy: string | null;
  events: { id: string; caseNo: number; kind: HoldEventRow['kind']; actorUserId: string | null; reason: string | null; detail: Record<string, unknown>; hasEvidence: boolean; createdAt: Date }[];
}

/**
 * The hold of an order and its events (design §6, `shipments.reconciliation.read_evidence`): who reported what and why, the
 * carrier rows that were in flight, and what the resolver decided. The files are not served here (no byte is returned); `hasEvidence`
 * says whether one is stored. 404 when the order is not in this shop or has no hold; the permission is checked after the order is found. Read only, no lock.
 */
@Injectable()
export class ReadOrderHold {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly holds: OrderHoldRepository,
  ) {}

  async execute(auth: AuthContext, orderId: string): Promise<HoldView> {
    const view = await this.tx.inTenant(auth, async (t) => {
      if (!(await this.holds.orderExists(t, orderId))) return undefined;
      if (!auth.permissions.has('shipments.reconciliation.read_evidence')) throw forbidden(); // after the order is found: another shop's id is 404 for anyone
      const row: (OrderHoldRow & { openedAt: Date; resolvedAt: Date | null; resolvedBy: string | null }) | undefined = await this.holds.rowOf(t, orderId);
      if (!row) return undefined;
      const events = await this.holds.events(t, row.id);
      return {
        orderId,
        holdId: row.id,
        state: row.state,
        caseNo: row.caseNo,
        openedAt: row.openedAt,
        resolvedAt: row.resolvedAt,
        resolvedBy: row.resolvedBy,
        events: events.map((e) => ({ id: e.id, caseNo: e.caseNo, kind: e.kind, actorUserId: e.actorUserId, reason: e.reason, detail: Object.fromEntries(Object.entries(e.detail).filter(([k]) => k !== 'stepUpStep')), hasEvidence: e.evidenceStorageKey !== null, createdAt: e.createdAt })),
      };
    });
    if (!view) throw notFound();
    return view;
  }
}

export interface HoldEvidenceFile {
  bytes: Buffer;
  contentType: EvidenceType;
  sha256: string;
  filename: string;
}

const TYPE_OF_EXTENSION: Record<string, EvidenceType> = { png: 'image/png', jpg: 'image/jpeg', pdf: 'application/pdf' };

/**
 * The stored evidence file of one hold event (`shipments.reconciliation.read_evidence`, checked after the order is found; another
 * shop's order is 404 for anyone). The bytes are re-hashed against the digest in the storage key and against their declared type, and
 * every read is audited (`order.hold_evidence_read`, who and which event; no byte and no storage key). 404 for an event without a file.
 */
@Injectable()
export class ReadHoldEvidence {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly holds: OrderHoldRepository,
    private readonly files: FileStore,
    private readonly audit: AuditLog,
  ) {}

  async execute(auth: AuthContext, orderId: string, eventId: string): Promise<HoldEvidenceFile> {
    const out = await this.tx.inTenant(auth, async (t): Promise<HoldEvidenceFile | undefined> => {
      if (!(await this.holds.orderExists(t, orderId))) return undefined;
      if (!auth.permissions.has('shipments.reconciliation.read_evidence')) throw forbidden();
      const event = await this.holds.eventOfOrder(t, orderId, eventId);
      const key = event?.evidenceStorageKey;
      if (!event || !key) return undefined;
      const m = /\/(\d+)-([0-9a-f]{64})\.(png|jpg|pdf)$/.exec(key);
      const bytes = await this.files.get(t, key);
      if (!m || !bytes) throw new Error(`HOLD_EVIDENCE_UNAVAILABLE (event ${eventId})`);
      const contentType = TYPE_OF_EXTENSION[m[3]!]!;
      const sha256 = createHash('sha256').update(bytes).digest('hex');
      if (sha256 !== m[2] || !evidenceMatchesType(bytes, contentType)) throw new Error(`HOLD_EVIDENCE_CORRUPT (event ${eventId})`); // not audited; the error log carries the event
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'order.hold_evidence_read', entityType: 'order', entityId: orderId, data: { eventId, caseNo: event.caseNo, evidenceSha256: sha256 } });
      return { bytes, contentType, sha256, filename: `hold-${event.caseNo}-${sha256.slice(0, 12)}.${m[3]}` };
    });
    if (!out) throw notFound();
    return out;
  }
}
