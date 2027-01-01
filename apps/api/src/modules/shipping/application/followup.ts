import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict, invalid, notFound } from '../../../shared/application/errors';
import { containsContactData } from '../../../shared/domain/contact-data';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { Outbox } from '../../outbox/application/outbox.port';
import { PolicyReader } from '../../policies/application/policies';
import { followUpMessage, nextStep, shouldStart, stopReasonFor, type StopReason } from '../domain/followup';
import type { ShipmentStatus } from '../domain/tracking';
import { CarrierAdapters, ShippingAccountRepository } from './ports';
import { ShipmentRepository } from './shipment-ports';

export type FollowUpStatus = 'ACTIVE' | 'HANDED_TO_STAFF' | 'STOPPED';

export interface FollowUpRow {
  id: string;
  shipmentId: string;
  status: FollowUpStatus;
  level: number;
  nextDueAt: Date | null;
  stopReason: StopReason | null;
  resolvedBy: string | null;
  startedAt: Date;
  closedAt: Date | null;
}

export interface FollowUpAttemptRow {
  id: string;
  followupId: string;
  level: number;
  kind: 'MESSAGE' | 'STAFF_TASK' | 'HANDED_TO_STAFF';
  channel: string | null;
  message: string | null;
  isSimulated: boolean;
  createdAt: Date;
}

export abstract class FollowUpRepository {
  /** Shipments at a trigger status, idle since `idleSince`, with no open follow-up and none since their last event. None of a cancelled order. */
  abstract candidates(
    tx: Tx,
    p: { statuses: ShipmentStatus[]; idleSince: Date; limit: number },
  ): Promise<{ id: string; status: ShipmentStatus; lastEventAt: Date | null; createdAt: Date }[]>;
  /** Undefined when the shipment already has an open follow-up. */
  abstract start(tx: Tx, tenantId: string, shipmentId: string, dueAt: Date): Promise<string | undefined>;
  /** Without those of a cancelled order: they rest, because there is no stop reason for that yet. */
  abstract due(tx: Tx, now: Date, limit: number): Promise<string[]>;
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<FollowUpRow | undefined>;
  abstract openFor(tx: Tx, shipmentId: string): Promise<string[]>;
  /** Refused by the database once the follow-up or its shipment stopped (FUP-03). */
  abstract insertAttempt(tx: Tx, a: Omit<FollowUpAttemptRow, 'id' | 'createdAt'> & { tenantId: string }): Promise<void>;
  abstract advance(tx: Tx, id: string, level: number, nextDueAt: Date): Promise<void>;
  abstract close(tx: Tx, id: string, p: { status: 'HANDED_TO_STAFF' | 'STOPPED'; level?: number; stopReason: StopReason | null; resolvedBy: string | null }): Promise<void>;
  abstract list(tx: Tx, p: { status: FollowUpStatus | null; shipmentId: string | null; limit: number }): Promise<FollowUpRow[]>;
  abstract attempts(tx: Tx, followupIds: string[]): Promise<FollowUpAttemptRow[]>;
  abstract shopName(tx: Tx, tenantId: string): Promise<string>;
}

/**
 * The follow-up tick (AUTOMATION_WORKFLOWS §5), scheduled per shop: starts follow-ups for stalled shipments,
 * then runs each due one in its own transaction. Each run locks the follow-up, then the shipment, and checks
 * every stop condition before anything is recorded or sent (FUP-02/03).
 */
@Injectable()
export class RunFollowUps {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: FollowUpRepository,
    private readonly shipments: ShipmentRepository,
    private readonly accounts: ShippingAccountRepository,
    private readonly adapters: CarrierAdapters,
    private readonly policies: PolicyReader,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  async execute(actor: { tenantId: string }, now = new Date(), limit = 200): Promise<{ started: number; processed: number; failed: number }> {
    const policy = await this.tx.inTenant(actor, async (t) => (await this.policies.get(t, 'followup')).value);
    let started = 0;
    if (policy.enabled) {
      started = await this.tx.inTenant(actor, async (t) => {
        const idleSince = new Date(now.getTime() - policy.idleHours * 3_600_000);
        let n = 0;
        for (const s of await this.repo.candidates(t, { statuses: policy.triggerStatuses, idleSince, limit })) {
          if (!shouldStart(s, policy, now)) continue;
          const id = await this.repo.start(t, actor.tenantId, s.id, now);
          if (!id) continue;
          n++;
          await this.audit.record(t, {
            tenantId: actor.tenantId,
            actorUserId: null,
            action: 'shipment.followup_started',
            entityType: 'shipment_followup',
            entityId: id,
            data: { shipmentId: s.id, status: s.status, actor: 'system:followup' },
          });
        }
        return n;
      });
    }
    const due = await this.tx.inTenant(actor, (t) => this.repo.due(t, now, limit));
    let failed = 0;
    for (const id of due) {
      try {
        await this.runOne(actor.tenantId, id, now);
      } catch {
        failed++; // rolled back; retried on the next tick
      }
    }
    return { started, processed: due.length, failed };
  }

  /** One due follow-up. Exposed for the race test (FUP-03). */
  runOne(tenantId: string, id: string, now: Date): Promise<'WAIT' | 'STOPPED' | 'SENT' | 'HANDED_TO_STAFF' | 'SKIPPED'> {
    return this.tx.inTenant({ tenantId }, async (t) => {
      const f = await this.repo.get(t, id, true);
      if (!f || f.status !== 'ACTIVE') return 'SKIPPED';
      const s = await this.shipments.get(t, f.shipmentId, true);
      if (!s) throw new Error('follow-up without shipment');
      // ADR-016 K-7: a follow-up opened before the order's late waybill was kept never acts on the now secondary parcel (no message, no
      // staff task); its status moves reach a person as SECONDARY_SHIPMENT_MOVED instead. It stays ACTIVE: closing it needs a stop
      // reason the schema does not have yet.
      if (s.secondary) return 'SKIPPED';
      const policy = (await this.policies.get(t, 'followup')).value;
      const account = s.shippingAccountId ? await this.accounts.get(t, s.shippingAccountId) : undefined;
      const accountActive = !account || account.status === 'active';
      const adapter = account && accountActive ? this.adapters.for(account) : undefined;
      const step = nextStep(f, { shipmentStatus: s.status, accountActive, channelAvailable: adapter?.capabilities.followUp === true }, policy, now);
      const audit = (action: string, data: Record<string, unknown>) =>
        this.audit.record(t, { tenantId, actorUserId: null, action, entityType: 'shipment_followup', entityId: id, data: { shipmentId: s.id, ...data, actor: 'system:followup' } });
      switch (step.kind) {
        case 'WAIT':
          return 'WAIT';
        case 'STOP':
          await this.repo.close(t, id, { status: 'STOPPED', stopReason: step.reason, resolvedBy: null });
          await audit('shipment.followup_stopped', { reason: step.reason });
          return 'STOPPED';
        case 'MESSAGE': {
          if (!adapter || !account) throw new Error('channel vanished');
          const message = followUpMessage({ shopName: await this.repo.shopName(t, tenantId), waybill: s.waybill, level: step.level });
          // Write before call, in the locked transaction: the database refuses the attempt if the follow-up or
          // the shipment stopped, and the request is only made once the attempt is recorded.
          await this.repo.insertAttempt(t, {
            tenantId,
            followupId: id,
            level: step.level,
            kind: 'MESSAGE',
            channel: `carrier:${s.carrierCode}`,
            message,
            isSimulated: adapter.simulated,
          });
          const sent = await adapter.requestFollowUp({ tenantId, account }, { waybill: s.waybill, message });
          if (sent.kind !== 'SENT') throw new Error('follow-up channel unavailable');
          await this.repo.advance(t, id, step.level, step.nextDueAt);
          await audit('shipment.followup_sent', { level: step.level, channel: `carrier:${s.carrierCode}`, nextDueAt: step.nextDueAt.toISOString() });
          return 'SENT';
        }
        case 'STAFF_TASK':
        case 'HANDED_TO_STAFF': {
          const reason = step.kind === 'STAFF_TASK' ? 'NO_CHANNEL' : 'LEVELS_EXHAUSTED';
          await this.repo.insertAttempt(t, { tenantId, followupId: id, level: step.level, kind: step.kind, channel: null, message: null, isSimulated: false });
          await this.repo.close(t, id, { status: 'HANDED_TO_STAFF', stopReason: null, resolvedBy: null });
          await audit('shipment.followup_handed_to_staff', { reason, level: step.level });
          await this.outbox.enqueue(t, tenantId, 'followup.handed_to_staff', {
            followupId: id,
            shipmentId: s.id,
            waybill: s.waybill,
            carrierCode: s.carrierCode,
            reason,
            level: step.level,
          });
          return 'HANDED_TO_STAFF';
        }
      }
    });
  }
}

/** `shipment.status_changed` consumer: DELIVERED / CANCELLED / RETURNED stop every open follow-up at once (FUP-02). */
@Injectable()
export class StopFollowUps {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: FollowUpRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(tenantId: string, p: { shipmentId: string; to: string }): Promise<{ stopped: number }> {
    const reason = stopReasonFor(p.to as ShipmentStatus);
    if (!reason) return Promise.resolve({ stopped: 0 });
    return this.tx.inTenant({ tenantId }, async (t) => {
      let stopped = 0;
      for (const id of await this.repo.openFor(t, p.shipmentId)) {
        const f = await this.repo.get(t, id, true);
        if (!f || f.status === 'STOPPED') continue;
        await this.repo.close(t, id, { status: 'STOPPED', stopReason: reason, resolvedBy: null });
        await this.audit.record(t, {
          tenantId,
          actorUserId: null,
          action: 'shipment.followup_stopped',
          entityType: 'shipment_followup',
          entityId: id,
          data: { shipmentId: p.shipmentId, reason, actor: 'system:followup' },
        });
        stopped++;
      }
      return { stopped };
    });
  }
}

/** A person resolved it (called the hub, rescheduled with the buyer…): the follow-up stops for good. */
@Injectable()
export class ResolveFollowUp {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: FollowUpRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, id: string, note: string): Promise<FollowUpRow> {
    if (containsContactData(note)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      const f = await this.repo.get(t, id, true);
      if (!f) throw notFound();
      if (f.status === 'STOPPED') throw conflict('FOLLOWUP_ALREADY_STOPPED', { stopReason: f.stopReason });
      await this.repo.close(t, id, { status: 'STOPPED', stopReason: 'RESOLVED_BY_STAFF', resolvedBy: auth.userId });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'shipment.followup_resolved',
        entityType: 'shipment_followup',
        entityId: id,
        data: { shipmentId: f.shipmentId, note },
      });
      const after = await this.repo.get(t, id);
      if (!after) throw notFound();
      return after;
    });
  }
}

@Injectable()
export class ListFollowUps {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: FollowUpRepository,
  ) {}

  execute(auth: AuthContext, p: { status: FollowUpStatus | null; shipmentId: string | null; limit: number }): Promise<(FollowUpRow & { attempts: FollowUpAttemptRow[] })[]> {
    return this.tx.inTenant(auth, async (t) => {
      const rows = await this.repo.list(t, p);
      const attempts = await this.repo.attempts(
        t,
        rows.map((r) => r.id),
      );
      return rows.map((r) => ({ ...r, attempts: attempts.filter((a) => a.followupId === r.id) }));
    });
  }
}
