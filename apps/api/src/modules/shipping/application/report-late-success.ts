import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { OpenOrderHold, type OpenOrderHoldResult } from './order-hold';

export interface ReportLateSuccessInput {
  /** The carrier that issued the second waybill (its code as LSC knows it, e.g. GHN). */
  carrierCode: string;
  waybill: string;
  reason: string;
}

/**
 * ADR-016 amendment of 2026-12-12, H-1 … H-3 (HOLD_DESIGN_12A §4, §8a): a member with `shipments.reconciliation.report_late_success` reports
 * that a carrier created a waybill for an order LSC had already submitted. That opens the durable order hold (OpenOrderHold:
 * one transaction, order lock first); no new carrier row can then be created or restarted for the order until the hold is
 * resolved by a different person (12d). The permission is checked by the route; the order is looked up under RLS, so
 * another shop's order is 404. The reporter is recorded as the actor of the OPENED event (H-3: it is never the resolver).
 */
@Injectable()
export class ReportLateSuccess {
  constructor(private readonly open: OpenOrderHold) {}

  execute(auth: AuthContext, orderId: string, input: ReportLateSuccessInput): Promise<OpenOrderHoldResult> {
    return this.open.execute(
      { tenantId: auth.tenantId, userId: auth.userId },
      { orderId, source: 'PERSON_REPORT', reason: input.reason, evidence: { carrierCode: input.carrierCode, waybill: input.waybill }, reported: { carrierCode: input.carrierCode, waybill: input.waybill } },
    );
  }
}
