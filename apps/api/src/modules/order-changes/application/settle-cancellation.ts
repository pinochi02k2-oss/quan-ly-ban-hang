import { Injectable } from '@nestjs/common';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { OrderCancellation } from '../../orders/application/cancel';
import type { OrderRow } from '../../orders/application/ports';
import { OrderParcels } from '../../shipping/application/parcel';
import { SubmitApprovedItem } from '../../shipping/application/submit-approved-item';
import { CancellationStanding } from './cancellation-standing';
import { ChangeRequestDesk, type Actor } from './desk';
import type { ChangeRequestRow } from './ports';

/**
 * Takes an approved cancellation as far as it goes at this moment (ADR-016 §3.3, steps 3a, 3d and 5; 11.E-B3, B4 and B13). It fails when
 * the carrier has picked the parcel up. It ends with the order when nothing is at the carrier any more, no hold is open, no other parcel
 * of the order is moving and the shop holds no money of it. Otherwise it waits, and whatever it waits for runs this again.
 */
@Injectable()
export class SettleCancellation {
  constructor(
    private readonly desk: ChangeRequestDesk,
    private readonly standing: CancellationStanding,
    private readonly parcels: OrderParcels,
    private readonly cancellation: OrderCancellation,
    private readonly submissions: SubmitApprovedItem,
  ) {}

  /** Returns whether the request has ended. The caller holds the locks of the order and of the request, which is approved. */
  async execute(t: Tx, by: Actor, o: OrderRow, r: ChangeRequestRow): Promise<boolean> {
    const now = await this.standing.of(t, o, r);
    const reports = now.parcel.kind === 'PARCEL' && now.parcel.shipmentId ? await this.parcels.reports(t, now.parcel.shipmentId) : [];
    if (now.standing === 'MOVED') {
      const pickup = reports.find((e) => e.taken && e.pickedUp);
      if (!pickup) throw new Error(`no report of the carrier explains the state of the parcel of order ${o.id}`);
      await this.desk.writeOutcome(t, by, r, now.about, { outcome: 'FAILED', reason: 'AFTER_PICKUP', source: { shipmentEventId: pickup.eventId } });
      await this.desk.end(t, by, r, 'FAILED', 'AFTER_PICKUP');
      return true;
    }
    if (!now.endKnown && (now.state === 'CANCELLED' || now.state === 'RETURNED')) {
      const end = reports.find((e) => e.taken && e.status === now.state);
      if (end) await this.desk.writeOutcome(t, by, r, now.about, { outcome: 'SUCCEEDED', parcelEnd: now.state, source: { shipmentEventId: end.eventId } });
    }
    if (now.waitsFor) return false;

    if (now.parcel.kind === 'FAILED' && !(await this.submissions.closeForChange(t, by, now.parcel.resultId))) throw conflict('CARRIER_OUTCOME_UNKNOWN');
    if (o.status !== 'CANCELLED') await this.cancellation.execute(t, by, o, r.reason, { changeRequestId: r.id });
    await this.desk.end(t, by, r, 'APPLIED');
    return true;
  }
}
