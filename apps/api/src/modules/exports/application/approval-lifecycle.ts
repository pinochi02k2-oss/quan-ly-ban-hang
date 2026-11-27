import { Injectable } from '@nestjs/common';
import type { Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { Outbox } from '../../outbox/application/outbox.port';
import { ApprovalRepository } from './approval-ports';
import type { VersionRow } from './ports';

/**
 * What happens to approval when a version stops being the one that will ship (ORDER_APPROVAL §6):
 * its open request closes, and an approval already given is invalidated — never edited. Called in the
 * same transaction that marks the version STALE or SUPERSEDED. Idempotent.
 */
@Injectable()
export class ApprovalLifecycle {
  constructor(
    private readonly approvals: ApprovalRepository,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  async versionLeaving(tx: Tx, actor: { tenantId: string; userId: string | null }, version: Pick<VersionRow, 'id' | 'versionNo'>, cause: string): Promise<void> {
    const request = await this.approvals.requestForVersion(tx, version.id, true);
    if (request?.status === 'OPEN') await this.approvals.closeRequest(tx, request.id, 'CLOSED', cause);
    const decision = await this.approvals.decisionForVersion(tx, version.id);
    if (!decision || decision.resultingStatus === 'REJECTED') return;
    if (!(await this.approvals.invalidate(tx, { tenantId: actor.tenantId, decisionId: decision.id, cause }))) return;
    await this.audit.record(tx, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: 'approval.invalidated',
      entityType: 'approval_decision',
      entityId: decision.id,
      data: { versionId: version.id, versionNo: version.versionNo, cause },
    });
    await this.outbox.enqueue(tx, actor.tenantId, 'approval.invalidated', { decisionId: decision.id, versionId: version.id });
  }
}
