import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { approvalDecided, approvalInvalidated, approvalRequired, cancellationEnded, changeDecided, changeRequested, followUpHandedToStaff, importBlocked, importPossible, type ChangeRequestFacts, type ImportWarningFacts, type Message, type NotificationKind, type PermissionMessage, type VersionFacts } from '../domain/messages';

export interface NotificationRow {
  id: string;
  kind: NotificationKind;
  title: string;
  body: string;
  link: string | null;
  entityType: string;
  entityId: string;
  createdAt: Date;
  readAt: Date | null;
}

export abstract class NotificationRepository {
  /** Active members of the shop holding the permission. */
  abstract membersWith(tx: Tx, permission: string): Promise<string[]>;
  abstract versionFacts(tx: Tx, versionId: string): Promise<VersionFacts | undefined>;
  /**
   * Who has an unread message that the batch of this version waits for them, and it still holds: it came with this version or an earlier one,
   * and nobody has decided about that one or a later one since.
   */
  abstract alreadyAsked(tx: Tx, versionId: string): Promise<string[]>;
  abstract decisionFacts(tx: Tx, decisionId: string): Promise<{ versionId: string; resultingStatus: string; approvedCount: number; rejectedCount: number; approvedBy: string } | undefined>;
  abstract changeRequestFacts(tx: Tx, id: string): Promise<(ChangeRequestFacts & { requestedBy: string }) | undefined>;
  /** Who can decide about a change of a sent order now (ADR-016 §3.6): the role for it, owner or manager, and a second factor. Active members only. */
  abstract changeApprovers(tx: Tx): Promise<string[]>;
  abstract owners(tx: Tx): Promise<string[]>;
  abstract ownersAndManagers(tx: Tx): Promise<string[]>;
  /** Undefined when no row of a File B waits any more. `open`: whether a warning of the shop is open now. */
  abstract importWarningFacts(tx: Tx): Promise<ImportWarningFacts | undefined>;
  abstract isActiveMember(tx: Tx, userId: string): Promise<boolean>;
  /** Idempotent per (source event, recipient). Returns how many rows were new. */
  abstract insert(tx: Tx, p: { tenantId: string; recipients: string[]; message: Message; entityType: string; entityId: string; sourceEventId: string }): Promise<number>;
  abstract list(tx: Tx, userId: string, p: { unreadOnly: boolean; limit: number }): Promise<NotificationRow[]>;
  abstract unreadCount(tx: Tx, userId: string): Promise<number>;
  /** False when the notification is not this user's (or does not exist). */
  abstract markRead(tx: Tx, userId: string, id: string): Promise<boolean>;
  abstract markAllRead(tx: Tx, userId: string): Promise<number>;
}

export type ApprovalEvent =
  | { topic: 'approval.requested'; id: string; payload: { versionId: string } }
  | { topic: 'approval.granted' | 'approval.rejected' | 'approval.invalidated'; id: string; payload: { decisionId: string; versionId: string } };

/**
 * Outbox consumer for the approval events (AUTOMATION_WORKFLOWS §8): approvers learn that a batch waits
 * for them or that their approval was invalidated; order staff learn the decision. In-app only for now
 * (email needs a verified sender: INTEGRATION_SPECIFICATION §7). Idempotent per event and recipient.
 * Each saved change of an order makes a new version, so a batch asks an approver once until they read it or somebody decides.
 */
@Injectable()
export class NotifyApprovalEvent {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: NotificationRepository,
  ) {}

  execute(tenantId: string, event: ApprovalEvent): Promise<{ created: number }> {
    return this.tx.inTenant({ tenantId }, async (t) => {
      const version = await this.repo.versionFacts(t, event.payload.versionId);
      if (!version) return { created: 0 };
      let message: PermissionMessage;
      let exclude: string[] = [];
      let entity: { type: string; id: string };
      if (event.topic === 'approval.requested') {
        if (!version.pending) return { created: 0 }; // decided or replaced meanwhile
        message = approvalRequired(version);
        exclude = await this.repo.alreadyAsked(t, event.payload.versionId);
        entity = { type: 'export_version', id: event.payload.versionId };
      } else {
        const d = await this.repo.decisionFacts(t, event.payload.decisionId);
        if (!d) return { created: 0 };
        entity = { type: 'approval_decision', id: event.payload.decisionId };
        if (event.topic === 'approval.invalidated') message = approvalInvalidated(version);
        else {
          message = approvalDecided(version, d);
          exclude = [d.approvedBy]; // the decider knows already
        }
      }
      const recipients = (await this.repo.membersWith(t, message.recipientsWith)).filter((u) => !exclude.includes(u));
      if (recipients.length === 0) return { created: 0 };
      return { created: await this.repo.insert(t, { tenantId, recipients, message, entityType: entity.type, entityId: entity.id, sourceEventId: event.id }) };
    });
  }
}

/** `followup.handed_to_staff` consumer (9.5): shop managers learn that a stalled shipment needs a person. Idempotent per event. */
@Injectable()
export class NotifyFollowUpHandedToStaff {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: NotificationRepository,
  ) {}

  execute(tenantId: string, event: { id: string; payload: { followupId: string; waybill: string; carrierCode: string; reason: 'NO_CHANNEL' | 'LEVELS_EXHAUSTED'; level: number } }): Promise<{ created: number }> {
    return this.tx.inTenant({ tenantId }, async (t) => {
      const message = followUpHandedToStaff(event.payload);
      const recipients = await this.repo.membersWith(t, message.recipientsWith);
      if (recipients.length === 0) return { created: 0 };
      return { created: await this.repo.insert(t, { tenantId, recipients, message, entityType: 'shipment_followup', entityId: event.payload.followupId, sourceEventId: event.id }) };
    });
  }
}

export interface ChangeRequestEvent {
  id: string;
  changeRequestId: string;
}

/**
 * `order.change_requested` consumer (step E1 of 11.E): whoever can decide about the request now, except the person who asked. When that
 * is nobody, the owners hear it. Idempotent per event and recipient.
 */
@Injectable()
export class NotifyChangeRequested {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: NotificationRepository,
  ) {}

  execute(tenantId: string, event: ChangeRequestEvent): Promise<{ created: number }> {
    return this.tx.inTenant({ tenantId }, async (t) => {
      const r = await this.repo.changeRequestFacts(t, event.changeRequestId);
      if (r?.status !== 'REQUESTED') return { created: 0 }; // decided or taken back meanwhile
      const approvers = (await this.repo.changeApprovers(t)).filter((u) => u !== r.requestedBy);
      const recipients = approvers.length > 0 ? approvers : await this.repo.owners(t);
      const message = changeRequested(r, approvers.length > 0);
      return { created: await this.repo.insert(t, { tenantId, recipients, message, entityType: 'order_change_request', entityId: event.changeRequestId, sourceEventId: event.id }) };
    });
  }
}

/** A consumer that tells the person who asked, while they are a member of the shop. Idempotent per event. */
abstract class NotifyRequester {
  protected constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: NotificationRepository,
    private readonly message: (r: ChangeRequestFacts) => Message,
  ) {}

  execute(tenantId: string, event: ChangeRequestEvent): Promise<{ created: number }> {
    return this.tx.inTenant({ tenantId }, async (t) => {
      const r = await this.repo.changeRequestFacts(t, event.changeRequestId);
      if (!r || !(await this.repo.isActiveMember(t, r.requestedBy))) return { created: 0 };
      return { created: await this.repo.insert(t, { tenantId, recipients: [r.requestedBy], message: this.message(r), entityType: 'order_change_request', entityId: event.changeRequestId, sourceEventId: event.id }) };
    });
  }
}

/** `order.change_decided` consumer. */
@Injectable()
export class NotifyChangeDecided extends NotifyRequester {
  constructor(tx: TransactionRunner, repo: NotificationRepository) {
    super(tx, repo, changeDecided);
  }
}

/** `order.change_ended` consumer (step E2 of 11.E): sent when somebody else or the carrier brought a cancellation to its end. */
@Injectable()
export class NotifyChangeEnded extends NotifyRequester {
  constructor(tx: TransactionRunner, repo: NotificationRepository) {
    super(tx, repo, cancellationEnded);
  }
}

/**
 * `shipping.import_blocked` and `shipping.import_possible` consumer (step 13.F, OD-8): the owners and the managers. Nothing is said that is
 * no longer so. Idempotent per event and recipient.
 */
@Injectable()
export class NotifyImportWarning {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: NotificationRepository,
  ) {}

  execute(tenantId: string, event: { id: string; warningId: string; blocked: boolean }): Promise<{ created: number }> {
    return this.tx.inTenant({ tenantId }, async (t) => {
      const w = await this.repo.importWarningFacts(t);
      if (w?.open !== event.blocked) return { created: 0 };
      const message = event.blocked ? importBlocked(w) : importPossible(w);
      return { created: await this.repo.insert(t, { tenantId, recipients: await this.repo.ownersAndManagers(t), message, entityType: 'import_block_warning', entityId: event.warningId, sourceEventId: event.id }) };
    });
  }
}

@Injectable()
export class ListMyNotifications {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: NotificationRepository,
  ) {}

  execute(auth: AuthContext, p: { unreadOnly: boolean; limit: number }): Promise<{ items: NotificationRow[]; unreadCount: number }> {
    return this.tx.inTenant(auth, async (t) => ({ items: await this.repo.list(t, auth.userId, p), unreadCount: await this.repo.unreadCount(t, auth.userId) }));
  }
}

@Injectable()
export class MarkNotificationRead {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: NotificationRepository,
  ) {}

  /** 404 for another user's notification, as for another shop's. */
  one(auth: AuthContext, id: string): Promise<{ unreadCount: number }> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.repo.markRead(t, auth.userId, id))) throw notFound();
      return { unreadCount: await this.repo.unreadCount(t, auth.userId) };
    });
  }

  all(auth: AuthContext): Promise<{ marked: number; unreadCount: number }> {
    return this.tx.inTenant(auth, async (t) => ({ marked: await this.repo.markAllRead(t, auth.userId), unreadCount: 0 }));
  }
}
