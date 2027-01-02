import { Injectable } from '@nestjs/common';
import { conflict, invalid, notFound } from '../../../shared/application/errors';
import { receiveEvidence, verifyEvidence, type EvidenceFile, type EvidenceInput } from '../../../shared/application/evidence';
import type { KeysetPage, KeysetPosition } from '../../../shared/application/keyset';
import { TransactionRunner } from '../../../shared/application/transaction';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { containsContactData } from '../../../shared/domain/contact-data';
import { AuditLog } from '../../audit/application/audit-log.port';
import { FileStore } from '../../exports/application/ports';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { CodExceptionRepository, type MoneyExceptionRow } from './cod-exception-ports';

export interface CodExceptionView {
  id: string;
  /** CARRIER_ROW: opened before the carrier row had a parcel. */
  place: MoneyExceptionRow['place'];
  kind: MoneyExceptionRow['kind'];
  status: 'OPEN' | 'RESOLVED';
  orderId: string;
  resultId: string;
  shipmentId: string | null;
  carrierCode: string;
  waybill: string | null;
  openedAt: Date;
  /** Computed now from the order, for an open one only. Null when it cannot be computed. */
  liveCod: string | null;
  codSent: string;
  codAccepted: string | null;
  /** What the exception said: amounts, statuses and ids. */
  detail: Record<string, unknown>;
  closing: { reason: string; closedBy: string; closedAt: Date; liveCod: string | null; codSent: string | null; codAccepted: string | null; hasEvidence: boolean } | null;
}

const view = (x: MoneyExceptionRow, liveCod: string | null): CodExceptionView => ({
  id: x.id,
  place: x.place,
  kind: x.kind,
  status: x.status,
  orderId: x.orderId,
  resultId: x.resultId,
  shipmentId: x.shipmentId,
  carrierCode: x.carrierCode,
  waybill: x.waybill,
  openedAt: x.openedAt,
  liveCod,
  codSent: x.codSent,
  codAccepted: x.codAccepted,
  detail: x.detail,
  closing:
    x.closedAt && x.closedBy !== null && x.reason !== null
      ? { reason: x.reason, closedBy: x.closedBy, closedAt: x.closedAt, liveCod: x.closedLiveCod, codSent: x.closedCodSent, codAccepted: x.closedCodAccepted, hasEvidence: x.evidenceStorageKey !== null }
      : null,
});

/** The exceptions about money of the shop, on carrier rows and on parcels, oldest first. */
@Injectable()
export class ListCodExceptions {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly cod: CodExceptionRepository,
    private readonly gate: SubmissionGate,
  ) {}

  execute(auth: AuthContext, p: { status: 'OPEN' | 'RESOLVED'; after: KeysetPosition | null; limit: number }): Promise<KeysetPage<CodExceptionView>> {
    return this.tx.inTenant(auth, async (t) => {
      const page = await this.cod.list(t, p);
      const live = new Map<string, string | null>();
      if (p.status === 'OPEN') for (const { orderId } of page.items) if (!live.has(orderId)) live.set(orderId, (await this.gate.liveFinalCod(t, auth, orderId)) ?? null);
      return { items: page.items.map((x) => view(x, live.get(x.orderId) ?? null)), next: page.next };
    });
  }
}

/**
 * Orders at a carrier whose payments need review now (ONE-63). Their COD has not changed, so there is no exception; that is no clearance to go on
 * delivering. Read at this moment, nothing is stored.
 */
@Injectable()
export class ListPaymentReviewsAtCarrier {
  private static readonly LIMIT = 200;

  constructor(
    private readonly tx: TransactionRunner,
    private readonly cod: CodExceptionRepository,
  ) {}

  async execute(auth: AuthContext): Promise<{ items: { orderId: string; paymentStatus: string }[]; more: boolean }> {
    const limit = ListPaymentReviewsAtCarrier.LIMIT;
    const rows = await this.tx.inTenant(auth, (t) => this.cod.paymentReviews(t, limit + 1));
    return { items: rows.slice(0, limit), more: rows.length > limit };
  }
}

export interface CloseCodExceptionInput {
  /** The live COD that the person saw; null when the page could not show one. */
  liveCod: string | null;
  reason: string;
  evidence: EvidenceInput;
}

/**
 * A person settled the COD with the carrier and closes the exception (ADR-016 OD-4, ONE-62): a reason, a file, and the live COD they saw. The
 * order is locked `FOR UPDATE`, as by everybody who changes its money and by the check (`FOR SHARE`), and the COD is computed again: another
 * one is 409 COD_CHANGED with the new number, so nobody closes what they have not seen. The three amounts are kept with the closing.
 */
@Injectable()
export class CloseCodException {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly cod: CodExceptionRepository,
    private readonly gate: SubmissionGate,
    private readonly files: FileStore,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, id: string, input: CloseCodExceptionInput): Promise<CodExceptionView> {
    if (containsContactData(input.reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    const { bytes, sha256, extension } = receiveEvidence(input.evidence);
    return this.tx.inTenant(auth, async (t) => {
      const before = await this.cod.get(t, id);
      if (!before || !(await this.gate.lockOrderExclusive(t, before.orderId))) throw notFound();
      const x = await this.cod.get(t, id);
      if (!x) throw notFound();
      if (x.status !== 'OPEN') throw conflict('EXCEPTION_ALREADY_RESOLVED');
      const live = (await this.gate.liveFinalCod(t, auth, x.orderId)) ?? null;
      if (live !== input.liveCod) throw conflict('COD_CHANGED', { liveCod: live });

      const key = `t/${auth.tenantId}/cod-exceptions/${id}-${sha256}.${extension}`;
      await this.files.put(t, auth.tenantId, key, bytes);
      if (!(await this.cod.close(t, { id, place: x.place, by: auth.userId, reason: input.reason, amounts: { live, sent: x.codSent, accepted: x.codAccepted }, evidenceStorageKey: key }))) throw conflict('EXCEPTION_ALREADY_RESOLVED');
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'shipping.cod_exception_closed',
        entityType: 'cod_exception',
        entityId: id,
        data: { kind: x.kind, place: x.place, orderId: x.orderId, resultId: x.resultId, shipmentId: x.shipmentId, liveCod: live, codSent: x.codSent, codAccepted: x.codAccepted, evidenceSha256: sha256 },
      });
      const closed = await this.cod.get(t, id);
      if (!closed) throw notFound();
      return view(closed, null);
    });
  }
}

/** The file of a closing, compared with its digest; every read is in the audit log. 404 when there is none. */
@Injectable()
export class ReadCodEvidence {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly cod: CodExceptionRepository,
    private readonly files: FileStore,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, id: string): Promise<EvidenceFile> {
    return this.tx.inTenant(auth, async (t) => {
      const key = (await this.cod.get(t, id))?.evidenceStorageKey;
      if (!key) throw notFound();
      const digest = /-([0-9a-f]{64})\.[a-z]+$/.exec(key)?.[1] ?? '';
      const file = verifyEvidence({ key, bytes: await this.files.get(t, key) }, digest, `COD exception ${id}`);
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'shipping.cod_evidence_read', entityType: 'cod_exception', entityId: id, data: { evidenceSha256: file.sha256 } });
      return file;
    });
  }
}
