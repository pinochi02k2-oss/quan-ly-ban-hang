import { Injectable } from "@nestjs/common";
import { z } from "zod";
import type { Tx } from "../../../shared/application/transaction";
import {
  execute,
  queryMany,
  queryOne,
} from "../../../shared/infrastructure/db/sql";
import {
  MessagingRepository,
  type MessageRow,
  type RefusalReason,
  type TemplateRow,
} from "../application/ports";

const templateRow: z.ZodType<TemplateRow> = z.object({
  id: z.string(),
  key: z.string(),
  version: z.number(),
  purpose: z.enum(["ORDER_UPDATES", "MARKETING"]),
  risk: z.enum(["LOW", "NORMAL"]),
  body: z.string(),
  variables: z.array(z.string()),
  status: z.enum(["ACTIVE", "ARCHIVED"]),
  createdBy: z.string(),
  createdAt: z.date(),
});
const TEMPLATE =
  'SELECT id, key, version, purpose, risk, body, variables, status, created_by AS "createdBy", created_at AS "createdAt" FROM message_templates';

const messageRow: z.ZodType<MessageRow> = z.object({
  id: z.string(),
  customerId: z.string(),
  orderId: z.string().nullable(),
  templateId: z.string(),
  purpose: z.enum(["ORDER_UPDATES", "MARKETING"]),
  contactChannel: z.enum(["MESSENGER", "ZALO", "SMS", "PHONE", "EMAIL"]),
  delivery: z.enum(["CLIPBOARD", "SIMULATED"]),
  bodyEnc: z.string(),
  aiDrafted: z.boolean(),
  aiRequestId: z.string().nullable(),
  status: z.enum(["DRAFT", "SENT", "REFUSED", "CANCELLED"]),
  draftedBy: z.string().nullable(),
  sentBy: z.string().nullable(),
  sentAutomatically: z.boolean(),
  refusalReason: z.enum(["NO_CONSENT", "CONSENT_WITHDRAWN"]).nullable(),
  isSimulated: z.boolean(),
  createdAt: z.date(),
  decidedAt: z.date().nullable(),
});
const MESSAGE = `SELECT id, customer_id AS "customerId", order_id AS "orderId", template_id AS "templateId", purpose, contact_channel AS "contactChannel", delivery, body_enc AS "bodyEnc",
  ai_drafted AS "aiDrafted", ai_request_id AS "aiRequestId", status, drafted_by AS "draftedBy", sent_by AS "sentBy", sent_automatically AS "sentAutomatically",
  refusal_reason AS "refusalReason", is_simulated AS "isSimulated", created_at AS "createdAt", decided_at AS "decidedAt" FROM messages`;

@Injectable()
export class PgMessagingRepository extends MessagingRepository {
  async insertTemplateVersion(
    tx: Tx,
    p: {
      tenantId: string;
      key: string;
      purpose: TemplateRow["purpose"];
      risk: TemplateRow["risk"];
      body: string;
      variables: string[];
      createdBy: string;
    },
  ): Promise<{ id: string; version: number }> {
    // Serialises concurrent versions of one key (the unique (key, version) index is the backstop).
    await execute(tx, "SELECT pg_advisory_xact_lock(hashtext($1))", [
      `message_template:${p.key}`,
    ]);
    const last = await queryOne(
      tx,
      z.object({ v: z.number().nullable() }),
      "SELECT max(version) AS v FROM message_templates WHERE key = $1",
      [p.key],
    );
    const version = (last?.v ?? 0) + 1;
    await execute(
      tx,
      "UPDATE message_templates SET status = 'ARCHIVED' WHERE key = $1 AND status = 'ACTIVE'",
      [p.key],
    );
    const row = await queryOne(
      tx,
      z.object({ id: z.string() }),
      "INSERT INTO message_templates (tenant_id, key, version, purpose, risk, body, variables, created_by) VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id",
      [
        p.tenantId,
        p.key,
        version,
        p.purpose,
        p.risk,
        p.body,
        p.variables,
        p.createdBy,
      ],
    );
    if (!row) throw new Error("template insert returned no id");
    return { id: row.id, version };
  }

  activeTemplate(tx: Tx, key: string): Promise<TemplateRow | undefined> {
    return queryOne(
      tx,
      templateRow,
      `${TEMPLATE} WHERE key = $1 AND status = 'ACTIVE'`,
      [key],
    );
  }

  getTemplate(tx: Tx, id: string): Promise<TemplateRow | undefined> {
    return queryOne(tx, templateRow, `${TEMPLATE} WHERE id = $1`, [id]);
  }

  listTemplates(
    tx: Tx,
    p: { includeArchived: boolean },
  ): Promise<TemplateRow[]> {
    return queryMany(
      tx,
      templateRow,
      `${TEMPLATE} WHERE ($1 OR status = 'ACTIVE') ORDER BY key, version DESC`,
      [p.includeArchived],
    );
  }

  async insertMessage(
    tx: Tx,
    p: Omit<
      MessageRow,
      | "id"
      | "status"
      | "sentBy"
      | "sentAutomatically"
      | "refusalReason"
      | "isSimulated"
      | "createdAt"
      | "decidedAt"
    > & { tenantId: string },
  ): Promise<string> {
    const row = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO messages (tenant_id, customer_id, order_id, template_id, purpose, contact_channel, delivery, body_enc, ai_drafted, ai_request_id, drafted_by, is_simulated)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $7 = 'SIMULATED') RETURNING id`,
      [
        p.tenantId,
        p.customerId,
        p.orderId,
        p.templateId,
        p.purpose,
        p.contactChannel,
        p.delivery,
        p.bodyEnc,
        p.aiDrafted,
        p.aiRequestId,
        p.draftedBy,
      ],
    );
    if (!row) throw new Error("message insert returned no id");
    return row.id;
  }

  getMessage(
    tx: Tx,
    id: string,
    lock = false,
  ): Promise<MessageRow | undefined> {
    return queryOne(
      tx,
      messageRow,
      `${MESSAGE} WHERE id = $1${lock ? " FOR UPDATE" : ""}`,
      [id],
    );
  }

  async decideMessage(
    tx: Tx,
    id: string,
    p: {
      status: "SENT" | "REFUSED" | "CANCELLED";
      sentBy: string | null;
      sentAutomatically: boolean;
      refusalReason: RefusalReason | null;
    },
  ): Promise<void> {
    await execute(
      tx,
      "UPDATE messages SET status = $2, sent_by = $3, sent_automatically = $4, refusal_reason = $5, decided_at = now() WHERE id = $1 AND status = 'DRAFT'",
      [id, p.status, p.sentBy, p.sentAutomatically, p.refusalReason],
    );
  }

  listMessages(
    tx: Tx,
    p: { customerId: string | null; limit: number },
  ): Promise<MessageRow[]> {
    return queryMany(
      tx,
      messageRow,
      `${MESSAGE} WHERE ($1::uuid IS NULL OR customer_id = $1) ORDER BY created_at DESC, id LIMIT $2`,
      [p.customerId, p.limit],
    );
  }

  async shopName(tx: Tx, tenantId: string): Promise<string> {
    const r = await queryOne(
      tx,
      z.object({ name: z.string() }),
      "SELECT name FROM tenants WHERE id = $1",
      [tenantId],
    );
    if (!r) throw new Error("tenant not found");
    return r.name;
  }
}
