import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict, notFound } from '../../../shared/application/errors';
import { receiveEvidence, verifyEvidence, type EvidenceFile, type EvidenceInput } from '../../../shared/application/evidence';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { FileStore } from '../../exports/application/ports';
import type { OrderRow } from '../../orders/application/ports';
import { OrderParcels } from '../../shipping/application/parcel';
import { RecordParcelEnd } from '../../shipping/application/parcel-end';
import { cancelRefusal, outcomeRefusal, type CancellationOutcome } from '../domain/cancellation';
import { CancellationStanding } from './cancellation-standing';
import { ChangeRequestDesk, assertNoContactData, type Actor } from './desk';
import type { ChangeRequestRow } from './ports';
import { SettleCancellation } from './settle-cancellation';
import { ChangeSituation, assertAllowed } from './situation';
import type { ChangeRequestSummary } from './views';

const assertCancellation = (r: ChangeRequestRow): void => {
  if (r.kind !== 'CANCEL_AFTER_SUBMISSION') throw conflict('NOT_A_CANCELLATION');
};

/**
 * Asks for the cancellation of an order that a carrier has (ADR-016 §3.3, 11.E-B2, B3 and B6). Nothing changes yet, except that no money
 * goes back from now on. It is possible before the pickup, and when nothing is at the carrier (any more). The request holds nothing about
 * the buyer, so an erased one does not stand in its way.
 */
@Injectable()
export class RequestCancellation {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly desk: ChangeRequestDesk,
    private readonly situation: ChangeSituation,
  ) {}

  async execute(auth: AuthContext, orderId: string, p: { orderVersion: number; reason: string }): Promise<ChangeRequestSummary> {
    assertNoContactData(p.reason);
    return this.tx.inTenant(auth, async (t) => {
      const o = await this.desk.orderToAsk(t, orderId, p.orderVersion);
      const parcel = await this.situation.parcel(t, orderId);
      await this.desk.assertNoneOpen(t, orderId);
      assertAllowed(cancelRefusal(parcel.state));
      return this.desk.enter(t, auth, o, parcel, { kind: 'CANCEL_AFTER_SUBMISSION', noPickupStated: false, parts: [], undoParts: [], content: null, reason: p.reason });
    });
  }
}

export interface CancellationOutcomeInput {
  said: CancellationOutcome;
  note: string | null;
  /** A picture of the portal, or what the carrier wrote. The parcel ends only with one. */
  evidence: EvidenceInput | null;
}

/**
 * Writes down what came of an approved cancellation on the portal of the carrier (ADR-016 §3.3, steps 2 to 3d; 11.E-B6, B10 and B12). It
 * is about the parcel that counts now. When the parcel has ended there, it ends here too, and the order with it if nothing else is left.
 */
@Injectable()
export class RecordCancellationOutcome {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly desk: ChangeRequestDesk,
    private readonly standing: CancellationStanding,
    private readonly settle: SettleCancellation,
    private readonly parcels: OrderParcels,
    private readonly parcelEnd: RecordParcelEnd,
    private readonly files: FileStore,
  ) {}

  async execute(auth: AuthContext, id: string, { said, note, evidence }: CancellationOutcomeInput): Promise<ChangeRequestSummary> {
    assertNoContactData(note);
    const file = evidence && receiveEvidence(evidence);
    return this.tx.inTenant(auth, async (t) => {
      const { o, r } = await this.desk.open(t, id);
      assertCancellation(r);
      if (r.status !== 'APPROVED') throw conflict('CANCELLATION_NOT_APPROVED', { status: r.status });
      const { parcel, about, state, standing, moneyHeld } = await this.standing.of(t, o, r);
      const shipment = parcel.kind === 'PARCEL' && parcel.shipmentId && parcel.status ? { shipmentId: parcel.shipmentId, orderId: o.id, status: parcel.status } : null;
      const pickupReported = shipment !== null && (await this.parcels.reports(t, shipment.shipmentId)).some((e) => e.pickedUp);
      assertAllowed(outcomeRefusal(said, { state, standing, tracked: parcel.kind !== 'PARCEL' || parcel.tracked, pickupReported, moneyHeld }));

      const outcomeId = randomUUID();
      const stored = file && (await this.store(t, auth.tenantId, `${id}/${outcomeId}`, file));
      await this.desk.writeOutcome(t, auth, r, about, { id: outcomeId, ...said, evidence: stored, note, source: { recordedBy: auth.userId } });

      let ended = said.outcome === 'FAILED';
      if (said.outcome === 'FAILED') await this.desk.end(t, auth, r, 'FAILED', said.reason);
      if (said.outcome === 'SUCCEEDED') {
        await this.parcelEnd.execute(t, auth, shipment!, said.parcelEnd);
        ended = await this.settle.execute(t, auth, o, r);
      }
      if (ended) await this.desk.announceEnd(t, auth, r);
      return this.desk.views.byId(t, id);
    });
  }

  private async store(t: Tx, tenantId: string, name: string, file: EvidenceFile): Promise<{ storageKey: string; sha256: string }> {
    const storageKey = `t/${tenantId}/change-requests/${name}.${file.extension}`;
    await this.files.put(t, tenantId, storageKey, file.bytes);
    return { storageKey, sha256: file.sha256 };
  }
}

/** Ends an approved cancellation, with its order, as soon as nothing stands in the way any more (ADR-016 §3.3, step 5). A second run changes nothing. */
@Injectable()
export class FinishCancellation {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly desk: ChangeRequestDesk,
    private readonly settle: SettleCancellation,
  ) {}

  /** By hand. The answer says what it still waits for. */
  execute(auth: AuthContext, id: string): Promise<ChangeRequestSummary> {
    return this.tx.inTenant(auth, async (t) => {
      const { o, r } = await this.desk.open(t, id);
      assertCancellation(r);
      await this.go(t, auth, o, r);
      return this.desk.views.byId(t, id);
    });
  }

  /** After something happened to an order for which its cancellation may have waited: to its parcel, its money or its hold. */
  after(tenantId: string, orderId: string): Promise<boolean> {
    const system: Actor = { tenantId, userId: null };
    return this.tx.inTenant(system, async (t) => {
      const open = await this.desk.requests.openOf(t, orderId);
      if (open?.kind !== 'CANCEL_AFTER_SUBMISSION') return false;
      const { o, r } = await this.desk.open(t, open.id);
      return this.go(t, system, o, r);
    });
  }

  private async go(t: Tx, by: Actor, o: OrderRow, r: ChangeRequestRow): Promise<boolean> {
    if (r.status !== 'APPROVED' || !(await this.settle.execute(t, by, o, r))) return false;
    await this.desk.announceEnd(t, by, r);
    return true;
  }
}

/** The file behind an outcome. Whoever may read the order may read it, and every time is written down. */
@Injectable()
export class ReadCancellationEvidence {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly desk: ChangeRequestDesk,
    private readonly files: FileStore,
  ) {}

  execute(auth: AuthContext, id: string, outcomeId: string): Promise<EvidenceFile> {
    return this.tx.inTenant(auth, async (t) => {
      const r = await this.desk.requests.get(t, id);
      const stored = r && (await this.desk.requests.evidenceOf(t, id, outcomeId));
      if (!stored) throw notFound();
      const file = verifyEvidence({ key: stored.storageKey, bytes: await this.files.get(t, stored.storageKey) }, stored.sha256, `outcome ${outcomeId} of a cancellation`);
      await this.desk.record(t, auth, r.orderId, 'change_evidence_read', { changeRequestId: id, outcomeId, evidenceSha256: file.sha256 });
      return file;
    });
  }
}
