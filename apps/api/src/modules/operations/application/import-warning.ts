import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { forbidden } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { Outbox } from '../../outbox/application/outbox.port';

export type WarningCause = 'IMPORT_REFUSED' | 'AUTHORIZATION_GRANTED';
export type WarningEnd = 'NOTHING_WAITS' | 'NOT_BLOCKED';

export interface ImportWarningView {
  id: string;
  cause: WarningCause;
  openedAt: Date;
  /** Rows of a File B without a result. */
  waiting: number;
  /** The versions of these rows, oldest start first: at most 20 of them. */
  versions: { batchId: string; versionId: string; versionNo: number; waiting: number; startedAt: Date }[];
  versionCount: number;
  oldestStart: Date;
  /** When the last authorization that blocks the import ends by itself. Null: nothing blocks it any more. */
  blockedUntil: Date | null;
}

export abstract class ImportWarningRepository {
  /** The lock of O-42, shared: no authorization of the shop is granted or revoked until the commit. Comes before every other lock. */
  abstract lockAuthorizationsShared(tx: Tx, tenantId: string): Promise<void>;
  /** The same without waiting: false when an authorization is being granted or revoked in this moment. */
  abstract tryLockAuthorizationsShared(tx: Tx, tenantId: string): Promise<boolean>;
  abstract openWarning(tx: Tx): Promise<{ id: string; cause: WarningCause; openedAt: Date } | undefined>;
  /** The same one, locked until the commit. */
  abstract lockOpenWarning(tx: Tx): Promise<string | undefined>;
  abstract countWaiting(tx: Tx): Promise<number>;
  /** When the last effective authorization with `shipments.dispatch` ends, by the clock of the database. */
  abstract blockedUntil(tx: Tx): Promise<Date | null>;
  abstract waitingVersions(tx: Tx, limit: number): Promise<{ count: number; versions: ImportWarningView['versions'] }>;
  /** Undefined when one is open already. */
  abstract insert(tx: Tx, tenantId: string, cause: WarningCause): Promise<string | undefined>;
  abstract end(tx: Tx, id: string, reason: WarningEnd): Promise<void>;
  /** Whether this membership has the role of an owner or of a manager of the shop. */
  abstract isOwnerOrManager(tx: Tx, membershipId: string): Promise<boolean>;
}

interface Actor {
  tenantId: string;
  userId: string | null;
}

/**
 * The warning that rows of a File B wait because nobody may import the result file (ADR-016 MT-1, OD-8). It opens and ends in the transaction
 * of what led to it. It writes to the audit log, so it comes after every other lock of that transaction.
 */
@Injectable()
export class ImportWarnings {
  constructor(
    private readonly repo: ImportWarningRepository,
    private readonly outbox: Outbox,
    private readonly audit: AuditLog,
  ) {}

  /** The caller holds the lock of O-42. Nothing happens when nothing waits, nothing blocks, or one is open already. */
  async open(t: Tx, actor: Actor, cause: WarningCause): Promise<void> {
    if ((await this.repo.countWaiting(t)) === 0 || (await this.repo.blockedUntil(t)) === null) return;
    const id = await this.repo.insert(t, actor.tenantId, cause);
    if (id) await this.tell(t, actor, id, 'shipping.import_blocked', 'import_warning.opened', { cause });
  }

  /**
   * An import was refused. In a transaction of its own, so the block may have been lifted meanwhile. It does not wait for a grant or a
   * revocation that runs in this moment: the grant opens the warning itself, and after a revocation the next refusal does, if there is one.
   */
  async openAfterRefusal(t: Tx, actor: Actor): Promise<void> {
    if (await this.repo.tryLockAuthorizationsShared(t, actor.tenantId)) await this.open(t, actor, 'IMPORT_REFUSED');
  }

  /**
   * Ends the open one when its reason is gone. Without the lock of O-42 (`ROWS`) only the rows count: an authorization that is being granted
   * in this moment cannot be seen.
   */
  async endIfOver(t: Tx, actor: Actor, by: 'ROWS_OR_BLOCK' | 'ROWS'): Promise<void> {
    const id = await this.repo.lockOpenWarning(t);
    if (!id) return;
    if ((await this.repo.countWaiting(t)) === 0) {
      await this.repo.end(t, id, 'NOTHING_WAITS');
      await this.audit.record(t, { ...this.of(actor, id), action: 'import_warning.ended', data: { reason: 'NOTHING_WAITS' } });
    } else if (by === 'ROWS_OR_BLOCK' && (await this.repo.blockedUntil(t)) === null) {
      await this.repo.end(t, id, 'NOT_BLOCKED');
      await this.tell(t, actor, id, 'shipping.import_possible', 'import_warning.ended', { reason: 'NOT_BLOCKED' });
    }
  }

  private async tell(t: Tx, actor: Actor, id: string, topic: string, action: string, data: Record<string, unknown>): Promise<void> {
    await this.outbox.enqueue(t, actor.tenantId, topic, { warningId: id });
    await this.audit.record(t, { ...this.of(actor, id), action, data });
  }

  private of = (actor: Actor, id: string) => ({ tenantId: actor.tenantId, actorUserId: actor.userId, entityType: 'import_block_warning', entityId: id });
}

/** Ends a warning whose authorization expired: no code runs at that moment. */
@Injectable()
export class SweepImportWarning {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ImportWarningRepository,
    private readonly warnings: ImportWarnings,
  ) {}

  execute(tenantId: string): Promise<void> {
    return this.tx.inTenant({ tenantId }, async (t) => {
      await this.repo.lockAuthorizationsShared(t, tenantId);
      await this.warnings.endIfOver(t, { tenantId, userId: null }, 'ROWS_OR_BLOCK');
    });
  }
}

/** For the owners and the managers of the shop, never for an operator (OD-8). The figures are those of this moment. */
@Injectable()
export class ReadImportWarning {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ImportWarningRepository,
  ) {}

  execute(auth: AuthContext): Promise<ImportWarningView | null> {
    if (auth.actor.kind === 'operator') throw forbidden('OPERATOR_NOT_ALLOWED');
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.repo.isOwnerOrManager(t, auth.membershipId))) throw forbidden();
      const open = await this.repo.openWarning(t);
      if (!open) return null;
      const { count, versions } = await this.repo.waitingVersions(t, 20);
      if (versions.length === 0) return null;
      return { ...open, waiting: await this.repo.countWaiting(t), versions, versionCount: count, oldestStart: versions[0]!.startedAt, blockedUntil: await this.repo.blockedUntil(t) };
    });
  }
}
