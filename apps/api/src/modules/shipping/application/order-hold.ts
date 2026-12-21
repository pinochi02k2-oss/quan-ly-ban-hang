import { Injectable } from '@nestjs/common';
import { notFound } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { Outbox } from '../../outbox/application/outbox.port';
import { OrderHoldRepository } from './order-hold-ports';

interface Actor {
  tenantId: string;
  userId: string | null;
}

export interface OpenOrderHoldInput {
  orderId: string;
  /** Where the evidence came from (design §4): a person's report first; a lookup or the tracking feed later. */
  source: 'PERSON_REPORT';
  reason: string;
  /** The waybill and carrier reported, and anything else the reporter knows (stored as is in the event). */
  evidence: Record<string, unknown>;
  /** ADR-016 K-4.3: the waybill and carrier reported, as a structured field of the event (`detail.reported`); a kept waybill must be one of them. */
  reported?: { carrierCode: string; waybill: string };
  evidenceStorageKey?: string | null;
}

export interface OpenOrderHoldResult {
  holdId: string;
  caseNo: number;
  event: 'OPENED' | 'REOPENED' | 'EVIDENCE_ADDED';
  /** Live carrier rows found when the hold opened: a row that was sent but not settled is a duplicate risk (HD-6). */
  inFlight: { resultId: string; status: string; waybill: string | null; carrierCode: string }[];
}

/**
 * HD-2: the evidence and the move to OPEN are written in one transaction, under the coordinating lock: the order row
 * FOR UPDATE (it conflicts with the FOR SHARE that every submission holds until its REQUESTING row commits), then the
 * hold row, the live carrier rows, the event, the audit record and the outbox event. Internal for now: the route and
 * its permission come in 12c (docs/phase-11/HOLD_DESIGN_12A.md §4, §8).
 */
@Injectable()
export class OpenOrderHold {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly holds: OrderHoldRepository,
    private readonly gate: SubmissionGate,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(actor: Actor, input: OpenOrderHoldInput): Promise<OpenOrderHoldResult> {
    return this.tx.inTenant(actor, async (t) => {
      if (!(await this.gate.lockOrderExclusive(t, input.orderId))) throw notFound(); // not in this tenant (RLS) or not there
      const current = await this.holds.get(t, input.orderId, 'UPDATE');
      const live = await this.holds.liveRows(t, input.orderId);
      const inFlight = live.map((r) => ({ resultId: r.id, status: r.status, waybill: r.waybill, carrierCode: r.carrierCode }));
      let hold = current;
      let event: OpenOrderHoldResult['event'];
      if (!hold) {
        hold = await this.holds.insert(t, { tenantId: actor.tenantId, orderId: input.orderId });
        event = 'OPENED';
      } else if (hold.state === 'RESOLVED') {
        hold = await this.holds.reopen(t, hold);
        event = 'REOPENED';
      } else {
        event = 'EVIDENCE_ADDED'; // an open case takes new evidence as an event of the same case
      }
      // duplicateRisk: a live row whose send is not settled as SUCCEEDED (REQUESTING, UNKNOWN, FAILED_RETRYABLE, MANUAL_*): a carrier
      // request may exist that LSC cannot see; the database cannot recall it, so it is kept as evidence (HD-6).
      const detail = { source: input.source, evidence: input.evidence, ...(input.reported ? { reported: input.reported } : {}), inFlight, duplicateRisk: inFlight.some((r) => r.status !== 'SUCCEEDED') };
      await this.holds.addEvent(t, {
        tenantId: actor.tenantId,
        holdId: hold.id,
        caseNo: hold.caseNo,
        kind: event,
        actorUserId: actor.userId,
        reason: input.reason,
        detail,
        evidenceStorageKey: input.evidenceStorageKey ?? null,
      });
      await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'order.hold_opened', entityType: 'order', entityId: input.orderId, data: { holdId: hold.id, caseNo: hold.caseNo, event, source: input.source } });
      await this.outbox.enqueue(t, actor.tenantId, 'order.hold_opened', { orderId: input.orderId, holdId: hold.id, caseNo: hold.caseNo });
      return { holdId: hold.id, caseNo: hold.caseNo, event, inFlight };
    });
  }
}
