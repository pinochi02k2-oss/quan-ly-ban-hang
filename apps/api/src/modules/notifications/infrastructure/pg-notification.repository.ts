import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { parcelAtCarrier } from '../../../shared/infrastructure/db/secondary-shipment';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { NotificationRepository, type NotificationRow } from '../application/notifications';
import { NOTIFICATION_KINDS, type ImportWarningFacts, type Message, type VersionFacts } from '../domain/messages';

const row: z.ZodType<NotificationRow> = z.object({
  id: z.string(),
  kind: z.enum(NOTIFICATION_KINDS),
  title: z.string(),
  body: z.string(),
  link: z.string().nullable(),
  entityType: z.string(),
  entityId: z.string(),
  createdAt: z.date(),
  readAt: z.date().nullable(),
});

@Injectable()
export class PgNotificationRepository extends NotificationRepository {
  async membersWith(tx: Tx, permission: string): Promise<string[]> {
    const rows = await queryMany(
      tx,
      z.object({ userId: z.string() }),
      `SELECT DISTINCT m.user_id AS "userId"
         FROM tenant_members m
         JOIN tenant_member_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
         JOIN role_permissions rp ON rp.tenant_id = mr.tenant_id AND rp.role_id = mr.role_id
        WHERE m.status = 'active' AND rp.permission_code = $1
        ORDER BY 1`,
      [permission],
    );
    return rows.map((r) => r.userId);
  }

  versionFacts(tx: Tx, versionId: string): Promise<VersionFacts | undefined> {
    return queryOne(
      tx,
      z.object({ pending: z.boolean(), batchId: z.string(), versionNo: z.number().int(), livestreamTitle: z.string() }),
      `SELECT v.status = 'PENDING_APPROVAL' AS pending, v.batch_id AS "batchId", v.version_no AS "versionNo", l.title AS "livestreamTitle"
         FROM order_export_versions v
         JOIN order_export_batches b ON b.tenant_id = v.tenant_id AND b.id = v.batch_id
         JOIN livestreams l ON l.tenant_id = b.tenant_id AND l.id = b.livestream_id
        WHERE v.id = $1`,
      [versionId],
    );
  }

  async alreadyAsked(tx: Tx, versionId: string): Promise<string[]> {
    const rows = await queryMany(
      tx,
      z.object({ userId: z.string() }),
      `SELECT DISTINCT n.recipient_user_id AS "userId"
         FROM order_export_versions v
         JOIN order_export_versions told ON told.tenant_id = v.tenant_id AND told.batch_id = v.batch_id AND told.version_no <= v.version_no
         JOIN notifications n ON n.tenant_id = told.tenant_id AND n.entity_id = told.id
        WHERE v.id = $1 AND n.kind = 'APPROVAL_REQUIRED' AND n.read_at IS NULL
          AND NOT EXISTS (SELECT 1 FROM approval_decisions d JOIN order_export_versions decided ON decided.tenant_id = d.tenant_id AND decided.id = d.export_version_id
                           WHERE decided.tenant_id = v.tenant_id AND decided.batch_id = v.batch_id AND decided.version_no >= told.version_no)`,
      [versionId],
    );
    return rows.map((r) => r.userId);
  }

  decisionFacts(tx: Tx, decisionId: string) {
    return queryOne(
      tx,
      z.object({ versionId: z.string(), resultingStatus: z.string(), approvedCount: z.number().int(), rejectedCount: z.number().int(), approvedBy: z.string() }),
      `SELECT d.export_version_id AS "versionId", d.resulting_status AS "resultingStatus",
              (SELECT count(*)::int FROM approval_items a WHERE a.tenant_id = d.tenant_id AND a.decision_id = d.id AND a.outcome = 'APPROVED') AS "approvedCount",
              (SELECT count(*)::int FROM approval_items a WHERE a.tenant_id = d.tenant_id AND a.decision_id = d.id AND a.outcome = 'REJECTED') AS "rejectedCount",
              d.approved_by AS "approvedBy"
         FROM approval_decisions d
        WHERE d.id = $1`,
      [decisionId],
    );
  }

  changeRequestFacts(tx: Tx, id: string) {
    return queryOne(
      tx,
      z.object({ id: z.string(), cancel: z.boolean(), status: z.string(), requestedBy: z.string(), onPortal: z.boolean() }),
      `SELECT q.id, q.kind = 'CANCEL_AFTER_SUBMISSION' AS cancel, q.status, q.requested_by AS "requestedBy",
              CASE q.kind WHEN 'CHANGE' THEN cardinality(q.parts) > 0 AND q.parcel_state <> 'SENDING_FAILED' ELSE ${parcelAtCarrier('q.order_id')} END AS "onPortal"
         FROM order_change_requests q WHERE q.id = $1`,
      [id],
    );
  }

  changeApprovers(tx: Tx): Promise<string[]> {
    return this.activeMembers(tx, "bool_or(r.code = 'order_change_approver') AND bool_or(r.code IN ('shop_owner', 'shop_manager')) AND u.totp_enabled");
  }

  owners(tx: Tx): Promise<string[]> {
    return this.activeMembers(tx, "bool_or(r.code = 'shop_owner')");
  }

  ownersAndManagers(tx: Tx): Promise<string[]> {
    return this.activeMembers(tx, "bool_or(r.code IN ('shop_owner', 'shop_manager'))");
  }

  importWarningFacts(tx: Tx): Promise<ImportWarningFacts | undefined> {
    return queryOne(
      tx,
      z.object({ open: z.boolean(), waiting: z.number().int(), batchId: z.string() }),
      `SELECT EXISTS (SELECT 1 FROM import_block_warnings WHERE ended_at IS NULL) AS open, (count(*) OVER ())::int AS waiting, v.batch_id AS "batchId"
         FROM carrier_batch_results r JOIN order_export_versions v ON v.tenant_id = r.tenant_id AND v.id = r.version_id
        WHERE r.status = 'MANUAL_SUBMITTING' ORDER BY r.created_at, r.id LIMIT 1`,
    );
  }

  async isActiveMember(tx: Tx, userId: string): Promise<boolean> {
    return (await this.activeMembers(tx, 'true')).includes(userId);
  }

  /** The users of the active members whose roles meet this condition. */
  private async activeMembers(tx: Tx, having: string): Promise<string[]> {
    const rows = await queryMany(
      tx,
      z.object({ userId: z.string() }),
      `SELECT m.user_id AS "userId"
         FROM tenant_members m JOIN users u ON u.id = m.user_id
         LEFT JOIN tenant_member_roles mr ON mr.tenant_id = m.tenant_id AND mr.membership_id = m.id
         LEFT JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id
        WHERE m.status = 'active' AND u.status = 'active'
        GROUP BY m.user_id, u.totp_enabled HAVING ${having} ORDER BY 1`,
    );
    return rows.map((r) => r.userId);
  }

  async insert(tx: Tx, p: { tenantId: string; recipients: string[]; message: Message; entityType: string; entityId: string; sourceEventId: string }): Promise<number> {
    const r = await queryOne(
      tx,
      z.object({ n: z.number().int() }),
      `WITH ins AS (
         INSERT INTO notifications (tenant_id, recipient_user_id, kind, title, body, link, entity_type, entity_id, source_event_id)
         SELECT $1, u, $3, $4, $5, $6, $7, $8, $9 FROM unnest($2::uuid[]) AS u
         ON CONFLICT (tenant_id, source_event_id, recipient_user_id) DO NOTHING RETURNING 1)
       SELECT count(*)::int AS n FROM ins`,
      [p.tenantId, p.recipients, p.message.kind, p.message.title, p.message.body, p.message.link, p.entityType, p.entityId, p.sourceEventId],
    );
    return r?.n ?? 0;
  }

  list(tx: Tx, userId: string, p: { unreadOnly: boolean; limit: number }): Promise<NotificationRow[]> {
    return queryMany(
      tx,
      row,
      `SELECT id, kind, title, body, link, entity_type AS "entityType", entity_id AS "entityId", created_at AS "createdAt", read_at AS "readAt"
         FROM notifications WHERE recipient_user_id = $1 AND (NOT $2 OR read_at IS NULL)
        ORDER BY created_at DESC, id LIMIT $3`,
      [userId, p.unreadOnly, p.limit],
    );
  }

  async unreadCount(tx: Tx, userId: string): Promise<number> {
    return (await queryOne(tx, z.object({ n: z.number().int() }), 'SELECT count(*)::int AS n FROM notifications WHERE recipient_user_id = $1 AND read_at IS NULL', [userId]))?.n ?? 0;
  }

  async markRead(tx: Tx, userId: string, id: string): Promise<boolean> {
    const r = await queryOne(tx, z.object({ ok: z.boolean() }), 'SELECT EXISTS (SELECT 1 FROM notifications WHERE id = $1 AND recipient_user_id = $2) AS ok', [id, userId]);
    if (!r?.ok) return false;
    await execute(tx, 'UPDATE notifications SET read_at = now() WHERE id = $1 AND recipient_user_id = $2 AND read_at IS NULL', [id, userId]);
    return true;
  }

  async markAllRead(tx: Tx, userId: string): Promise<number> {
    const r = await queryOne(
      tx,
      z.object({ n: z.number().int() }),
      'WITH u AS (UPDATE notifications SET read_at = now() WHERE recipient_user_id = $1 AND read_at IS NULL RETURNING 1) SELECT count(*)::int AS n FROM u',
      [userId],
    );
    return r?.n ?? 0;
  }
}
