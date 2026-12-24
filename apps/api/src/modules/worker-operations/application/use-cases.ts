import { Injectable } from '@nestjs/common';
import { AppError, conflict, forbidden } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import type { WorkerHealth } from '../../../shared/application/worker-health';
import { maskPii } from '../../../shared/domain/mask-pii';
import { AuditLog } from '../../audit/application/audit-log.port';
import { ResolveActorRights } from '../../identity/application/actor-rights';
import { OutboxOperations, type DeadEvent } from '../../outbox/application/outbox-operations.port';
import { TOPIC_PERMISSIONS } from './topic-permissions';

export interface ReplayRequest {
  tenantId: string;
  eventId: string;
  actorUserId: string;
  reason: string;
}

/**
 * Sends a dead event back to the outbox (ADR-022 WO-5). One transaction reads the row, checks the actor, changes the row and
 * writes the audit record, so an event is never replayed without its record. The relay then publishes it like any other,
 * with or without Redis. The handler's own rules still apply: `carrier.submit_item` looks up first (WRK-19).
 */
@Injectable()
export class ReplayDeadEvent {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly outbox: OutboxOperations,
    private readonly rights: ResolveActorRights,
    private readonly audit: AuditLog,
  ) {}

  execute(p: ReplayRequest): Promise<{ eventId: string; topic: string; replay: number }> {
    return this.tx.inTenantWithoutKeys({ tenantId: p.tenantId, userId: p.actorUserId }, async (t) => {
      const event = await this.outbox.find(t, p.eventId);
      if (!event) throw new AppError('NOT_FOUND', 'EVENT_NOT_FOUND'); // also for another shop's event
      const permission = Object.hasOwn(TOPIC_PERMISSIONS, event.topic) ? TOPIC_PERMISSIONS[event.topic] : undefined;
      if (!permission) throw conflict('TOPIC_NOT_REPLAYABLE');
      const actor = await this.rights.inShop(t, { tenantId: p.tenantId, userId: p.actorUserId });
      if (!actor.permissions.has(permission)) throw forbidden('FORBIDDEN', { missing: [permission] });
      const replay = await this.outbox.replay(t, p.eventId);
      if (replay === null) throw conflict('EVENT_NOT_DEAD'); // two replays at once: only one can change the row
      await this.audit.record(t, {
        tenantId: p.tenantId,
        actorUserId: p.actorUserId,
        action: 'queue.dead_letter_replayed',
        entityType: 'outbox_event',
        entityId: p.eventId,
        data: {
          topic: event.topic,
          replay,
          previousErrorClass: event.errorClass,
          previousErrorCode: event.errorCode,
          actorKind: actor.kind,
          assignmentId: actor.assignmentId,
          reason: maskPii(p.reason).text, // nothing can be erased from the audit log
        },
      });
      return { eventId: p.eventId, topic: event.topic, replay };
    });
  }
}

/** The newest dead events of one shop, without message or payload. */
@Injectable()
export class ListDeadEvents {
  static readonly LIMIT = 100;

  constructor(
    private readonly tx: TransactionRunner,
    private readonly outbox: OutboxOperations,
  ) {}

  execute(tenantId: string): Promise<{ count: number; events: DeadEvent[] }> {
    return this.tx.inTenantWithoutKeys({ tenantId }, async (t) => {
      // A mistyped id must not read as "no dead events".
      if (!(await this.outbox.shopExists(t))) throw new AppError('NOT_FOUND', 'SHOP_NOT_FOUND');
      return this.outbox.listDead(t, ListDeadEvents.LIMIT);
    });
  }
}

/**
 * Schedules the due carrier lookups of every shop through the outbox (ADR-022 WO-4). It writes no audit record: a named
 * exception to the audit rule (STEP_11H3_PLAN D-11). One statement serves all shops, so a record per event would hold the
 * audit lock of many shops in one transaction. `RunDueLookups` audits what it does.
 */
@Injectable()
export class ScheduleDueLookups {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly outbox: OutboxOperations,
  ) {}

  execute(): Promise<number> {
    return this.tx.withoutTenant((t) => this.outbox.scheduleLookups(t));
  }
}

/** The counts of the `worker.health` line, over every shop. */
@Injectable()
export class ReadWorkerHealth {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly outbox: OutboxOperations,
  ) {}

  execute(): Promise<WorkerHealth> {
    return this.tx.withoutTenant((t) => this.outbox.health(t));
  }
}
