import { notSecondaryShipment } from '../../../shared/infrastructure/db/secondary-shipment';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { PrivacyRepository, type CustomerExportRows, type ErasureRows, type RetentionCategory } from '../application/privacy';

const COMMENT_MARK = '[đã xoá]';
const AUTHOR_MARK = '[ẩn]';
/**
 * The customer's comments ($1): those that became an order line, and every other one written by one of their identities.
 * Compared inside the platform (a shop's TikTok account is TIKTOK_SHOP, its buyers are TIKTOK). Must run before the
 * identities are replaced.
 */
const COMMENT_OF_CUSTOMER = `(live_comments.customer_id = $1 OR EXISTS (
  SELECT 1 FROM customer_identities i
   WHERE i.customer_id = $1 AND i.platform_user_id = live_comments.author_platform_id
     AND i.platform = CASE live_comments.platform WHEN 'TIKTOK_SHOP' THEN 'TIKTOK' ELSE live_comments.platform END))`;
/** The webhook payloads of the customer ($1): of their comments, and every other one that names one of their identities. */
const EVENT_OF_CUSTOMER = `(id IN (SELECT webhook_event_id FROM live_comments WHERE webhook_event_id IS NOT NULL AND ${COMMENT_OF_CUSTOMER})
  OR EXISTS (SELECT 1 FROM customer_identities i JOIN social_accounts a ON a.id = webhook_events.social_account_id
              WHERE i.customer_id = $1 AND i.platform_user_id = webhook_events.payload->'data'->>'authorId'
                AND i.platform = CASE a.platform WHEN 'TIKTOK_SHOP' THEN 'TIKTOK' ELSE a.platform END))`;
const FINAL_SHIPMENT = "('DELIVERED', 'RETURNED', 'CANCELLED')";

/** Reads and redacts one customer's or one period's personal data (RLS scopes every statement to the shop). */
@Injectable()
export class PgPrivacyRepository extends PrivacyRepository {
  async exportRows(tx: Tx, customerId: string): Promise<CustomerExportRows | undefined> {
    const customer = await queryOne(
      tx,
      z.object({
        id: z.string(),
        displayName: z.string(),
        phoneEnc: z.string().nullable(),
        note: z.string().nullable(),
        status: z.string(),
        erasedAt: z.date().nullable(),
        createdAt: z.date(),
      }),
      'SELECT id, display_name AS "displayName", phone_enc AS "phoneEnc", note, status, erased_at AS "erasedAt", created_at AS "createdAt" FROM customers WHERE id = $1',
      [customerId],
    );
    if (!customer) return undefined;
    const p = [customerId];
    const identities = await queryMany(
      tx,
      z.object({ platform: z.string(), platformUserId: z.string(), displayName: z.string().nullable(), createdAt: z.date() }),
      'SELECT platform, platform_user_id AS "platformUserId", display_name AS "displayName", created_at AS "createdAt" FROM customer_identities WHERE customer_id = $1 ORDER BY created_at',
      p,
    );
    const addresses = await queryMany(
      tx,
      z.object({
        id: z.string(),
        recipientName: z.string(),
        phoneEnc: z.string(),
        lineEnc: z.string(),
        provinceCode: z.string(),
        districtCode: z.string().nullable(),
        wardCode: z.string(),
        status: z.string(),
        isDefault: z.boolean(),
      }),
      `SELECT id, recipient_name AS "recipientName", phone_enc AS "phoneEnc", line_enc AS "lineEnc", province_code AS "provinceCode", district_code AS "districtCode", ward_code AS "wardCode",
              status, is_default AS "isDefault" FROM customer_addresses WHERE customer_id = $1 ORDER BY created_at`,
      p,
    );
    const consents = await queryMany(
      tx,
      z.object({ purpose: z.string(), channel: z.string(), action: z.string(), noticeVersion: z.string(), recordedAt: z.date() }),
      'SELECT purpose, channel, action, notice_version AS "noticeVersion", recorded_at AS "recordedAt" FROM consent_records WHERE customer_id = $1 ORDER BY recorded_at',
      p,
    );
    const orderRows = await queryMany(
      tx,
      z.object({
        id: z.string(),
        status: z.string(),
        createdAt: z.date(),
        shipAddressEnc: z.string().nullable(),
        finalCod: z.string().nullable(),
        paymentStatus: z.string().nullable(),
      }),
      `SELECT o.id, o.status, o.created_at AS "createdAt", o.ship_address_enc AS "shipAddressEnc", s.final_cod::text AS "finalCod", s.payment_status AS "paymentStatus"
         FROM orders o LEFT JOIN order_payment_summaries s ON s.order_id = o.id WHERE o.customer_id = $1 ORDER BY o.created_at`,
      p,
    );
    const items = await queryMany(
      tx,
      z.object({ orderId: z.string(), sku: z.string(), quantity: z.number(), unitPrice: z.string(), status: z.string() }),
      'SELECT oi.order_id AS "orderId", oi.sku, oi.quantity, oi.unit_price::text AS "unitPrice", oi.status FROM order_items oi JOIN orders o ON o.id = oi.order_id WHERE o.customer_id = $1 ORDER BY oi.created_at',
      p,
    );
    const changeRequests = await queryMany(
      tx,
      z.object({
        orderId: z.string(),
        kind: z.string(),
        status: z.string(),
        requestedAt: z.date(),
        before: z.unknown(),
        beforeEnc: z.string().nullable(),
        proposed: z.unknown(),
        proposedEnc: z.string().nullable(),
        parts: z.array(z.string()),
        undoParts: z.array(z.string()),
      }),
      `SELECT q.order_id AS "orderId", q.kind, q.status, q.requested_at AS "requestedAt", q.before, q.before_enc AS "beforeEnc", q.proposed, q.proposed_enc AS "proposedEnc", q.parts, q.undo_parts AS "undoParts"
         FROM order_change_requests q JOIN orders o ON o.id = q.order_id WHERE o.customer_id = $1 ORDER BY q.requested_at, q.id`,
      p,
    );
    const payments = await queryMany(
      tx,
      z.object({ orderId: z.string(), amount: z.string(), method: z.string(), status: z.string(), occurredAt: z.date() }),
      'SELECT order_id AS "orderId", amount::text, method, status, occurred_at AS "occurredAt" FROM payment_transactions WHERE customer_id = $1 ORDER BY occurred_at',
      p,
    );
    // Every comment an erasure would reach, not only those that became an order line.
    const comments = await queryMany(
      tx,
      z.object({ id: z.string(), rawText: z.string(), authorName: z.string(), authorKnownByNameOnly: z.boolean(), receivedAt: z.date(), redactedAt: z.date().nullable() }),
      `SELECT id, raw_text AS "rawText", author_name AS "authorName", author_platform_id LIKE 'name:%' AS "authorKnownByNameOnly", received_at AS "receivedAt", redacted_at AS "redactedAt"
         FROM live_comments WHERE ${COMMENT_OF_CUSTOMER} ORDER BY received_at, id`,
      p,
    );
    const edits = await queryMany(
      tx,
      z.object({ commentId: z.string(), previousText: z.string(), newText: z.string(), editedAt: z.date() }),
      'SELECT comment_id AS "commentId", previous_text AS "previousText", new_text AS "newText", edited_at AS "editedAt" FROM live_comment_edits WHERE comment_id = ANY($1::uuid[]) ORDER BY edit_seq',
      [comments.map((c) => c.id)],
    );
    const messages = await queryMany(
      tx,
      z.object({ bodyEnc: z.string(), purpose: z.string(), status: z.string(), createdAt: z.date(), redactedAt: z.date().nullable() }),
      'SELECT body_enc AS "bodyEnc", purpose, status, created_at AS "createdAt", redacted_at AS "redactedAt" FROM messages WHERE customer_id = $1 ORDER BY created_at',
      p,
    );
    const riskEvents = await queryMany(
      tx,
      z.object({ kind: z.string(), reason: z.string().nullable(), occurredAt: z.date() }),
      'SELECT kind, reason, occurred_at AS "occurredAt" FROM customer_risk_events WHERE customer_id = $1 ORDER BY occurred_at',
      p,
    );
    return {
      customer,
      identities,
      addresses,
      consents,
      orders: orderRows.map((o) => ({
        ...o,
        items: items.filter((i) => i.orderId === o.id).map(({ orderId: _o, ...i }) => i),
        changeRequests: changeRequests.filter((q) => q.orderId === o.id).map(({ orderId: _o, ...q }) => q),
      })),
      payments,
      comments: comments.map(({ id, ...c }) => ({ ...c, edits: edits.filter((e) => e.commentId === id).map(({ commentId: _c, ...e }) => e) })),
      messages,
      riskEvents,
    };
  }

  async openOrders(tx: Tx, customerId: string): Promise<number> {
    const r = await queryOne(
      tx,
      z.object({ n: z.number() }),
      `SELECT count(*)::int AS n FROM orders o
        WHERE o.customer_id = $1
          AND (o.status <> 'CANCELLED' AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id AND s.status IN ${FINAL_SHIPMENT} AND ${notSecondaryShipment('s')}) -- ADR-016 K-7
               OR EXISTS (SELECT 1 FROM order_change_requests q WHERE q.order_id = o.id AND q.status IN ('REQUESTED', 'APPROVED')))`,
      [customerId],
    );
    return r?.n ?? 0;
  }

  lockCustomer(tx: Tx, customerId: string): Promise<{ erased: boolean } | undefined> {
    return queryOne(tx, z.object({ erased: z.boolean() }), 'SELECT erased_at IS NOT NULL AS erased FROM customers WHERE id = $1 FOR UPDATE', [customerId]);
  }

  async lockForErasure(tx: Tx, customerId: string): Promise<ErasureRows> {
    const lock = async (rows: string, param: unknown = customerId) =>
      (await queryMany(tx, z.object({ id: z.string() }), `SELECT id FROM ${rows} FOR NO KEY UPDATE NOWAIT`, [param])).map((r) => r.id);
    try {
      // The order of comment processing (LO-3, ADR-023 §2), although nothing here waits.
      const webhookEventIds = await lock(`webhook_events WHERE redacted_at IS NULL AND ${EVENT_OF_CUSTOMER}`);
      const commentIds = await lock(`live_comments WHERE redacted_at IS NULL AND ${COMMENT_OF_CUSTOMER}`);
      await lock('review_queue_items WHERE comment_id = ANY($1::uuid[])', commentIds);
      const addressIds = await lock('customer_addresses WHERE customer_id = $1');
      // Also the orders without a ship-to, so that nobody gives them one meanwhile. FOR UPDATE, because a new export version
      // reads the ship-to while it holds the order FOR KEY SHARE.
      const orders = await queryMany(
        tx,
        z.object({ orderId: z.string(), provinceCode: z.string().nullable(), wardCode: z.string().nullable() }),
        'SELECT id AS "orderId", ship_province_code AS "provinceCode", ship_ward_code AS "wardCode" FROM orders WHERE customer_id = $1 FOR UPDATE NOWAIT',
        [customerId],
      );
      await lock('order_change_requests WHERE redacted_at IS NULL AND order_id IN (SELECT id FROM orders WHERE customer_id = $1)');
      await lock('messages WHERE customer_id = $1 AND redacted_at IS NULL');
      const shipTos = orders.flatMap(({ orderId, provinceCode, wardCode }) => (provinceCode && wardCode ? [{ orderId, provinceCode, wardCode }] : []));
      return { addressIds, shipTos, webhookEventIds, commentIds };
    } catch (err) {
      if (typeof err === 'object' && err !== null && 'code' in err && err.code === '55P03') throw conflict('CUSTOMER_BUSY');
      throw err;
    }
  }

  async erase(
    tx: Tx,
    p: {
      customerId: string;
      addresses: { id: string; phoneEnc: string; phoneHmac: string; lineEnc: string }[];
      orders: { orderId: string; shipAddressEnc: string }[];
      webhookEventIds: string[];
      commentIds: string[];
      shipToMark: Record<string, string>;
      messageBodyEnc: string;
    },
  ): Promise<Record<string, number>> {
    const count = async (sql: string, params: unknown[]) => (await queryMany(tx, z.object({ id: z.string() }), `${sql} RETURNING id`, params)).length;
    const c = p.customerId;
    const out: Record<string, number> = {};
    out.addresses = 0;
    for (const a of p.addresses) {
      out.addresses += await count(
        "UPDATE customer_addresses SET recipient_name = '[đã xoá]', phone_enc = $2, phone_hmac = $3, line_enc = $4, is_default = false, status = 'archived', version = version + 1 WHERE id = $1",
        [a.id, a.phoneEnc, a.phoneHmac, a.lineEnc],
      );
    }
    out.orderAddresses = 0;
    // The ship-to is content of the order, so its version rises with it (ADR-016 R-03).
    for (const o of p.orders) out.orderAddresses += await count('UPDATE orders SET ship_address_enc = $2, ship_phone_hmac = NULL, version = version + 1 WHERE id = $1', [o.orderId, o.shipAddressEnc]);
    // None of them is open any more, or the erasure would have been refused.
    out.changeRequests = await count('UPDATE order_change_requests SET before_enc = NULL, proposed_enc = NULL, redacted_at = now() WHERE redacted_at IS NULL AND order_id IN (SELECT id FROM orders WHERE customer_id = $1)', [c]);
    out.webhookPayloads = await count(`UPDATE webhook_events SET payload = '{"redacted": true}'::jsonb, redacted_at = now() WHERE id = ANY($1::uuid[]) AND redacted_at IS NULL`, [p.webhookEventIds]);
    Object.assign(out, await this.redactComments(tx, p.commentIds));
    out.identities = await count(
      "UPDATE customer_identities SET platform_user_id = 'erased:' || id, display_name = NULL, redacted_at = now() WHERE customer_id = $1 AND redacted_at IS NULL",
      [c],
    );
    out.messages = await count('UPDATE messages SET body_enc = $2, redacted_at = now() WHERE customer_id = $1 AND redacted_at IS NULL', [c, p.messageBodyEnc]);
    // The stored answer of an order call keeps its row, so a retry is still answered and never makes a second order. After the messages, as in a retention run.
    out.storedAnswers = await count(
      `UPDATE idempotency_keys SET response_body = jsonb_set(response_body, '{shipTo}', (response_body->'shipTo') || $2::jsonb)
        WHERE response_body->>'id' = ANY($1::text[]) AND jsonb_typeof(response_body->'shipTo') = 'object'`,
      [p.orders.map((o) => o.orderId), JSON.stringify(p.shipToMark)],
    );
    out.expiredKeys = (await this.deleteExpiredKeys(tx)).affected;
    out.riskReasons = await count('UPDATE customer_risk_events SET reason = NULL, redacted_at = now() WHERE customer_id = $1 AND redacted_at IS NULL', [c]);
    // Last: from here on the database refuses a change of the addresses (0060).
    out.customer = await count(
      "UPDATE customers SET display_name = 'Khách đã xoá', phone_enc = NULL, phone_hmac = NULL, note = NULL, status = 'archived', erased_at = now(), version = version + 1 WHERE id = $1 AND erased_at IS NULL",
      [c],
    );
    return out;
  }

  async redactCommentsBefore(tx: Tx, cutoff: Date): Promise<number> {
    // Locked first, in the order in which comment processing locks them (LO-3, ADR-023 §2).
    const old = await queryMany(
      tx,
      z.object({ id: z.string() }),
      'SELECT id FROM live_comments WHERE redacted_at IS NULL AND received_at < $1 ORDER BY livestream_id, order_key, platform_comment_id FOR NO KEY UPDATE',
      [cutoff],
    );
    return (await this.redactComments(tx, old.map((c) => c.id))).comments;
  }

  /**
   * Redacts these comments, which the caller has locked, and everything that repeats them. The author id goes
   * too: it can be the buyer's name (`name:…`), and a later erasure skips a comment that is already redacted. Without
   * the text nobody can decide a review, so open ones are closed. An ORDERED comment keeps its line and customer.
   */
  private async redactComments(tx: Tx, commentIds: readonly string[]): Promise<{ comments: number; commentEdits: number; reviewItems: number }> {
    const idRow = z.object({ id: z.string() });
    const ids = (
      await queryMany(
        tx,
        idRow,
        `UPDATE live_comments SET raw_text = $2, author_name = $3, author_platform_id = 'erased:' || id, parse_result = NULL, redacted_at = now(),
                parse_status = CASE WHEN parse_status IN ('PENDING', 'NEEDS_REVIEW') THEN 'DISMISSED' ELSE parse_status END
          WHERE redacted_at IS NULL AND id = ANY($1::uuid[]) RETURNING id`,
        [commentIds, COMMENT_MARK, AUTHOR_MARK],
      )
    ).map((r) => r.id);
    const edits = await queryMany(
      tx,
      idRow,
      'UPDATE live_comment_edits SET previous_text = $2, new_text = $2, redacted_at = now() WHERE comment_id = ANY($1::uuid[]) AND redacted_at IS NULL RETURNING id',
      [ids, COMMENT_MARK],
    );
    const reviews = await queryMany(
      tx,
      idRow,
      `UPDATE review_queue_items
          SET resolution = CASE WHEN status = 'OPEN' THEN '{"reason": "comment_redacted"}'::jsonb ELSE jsonb_set(resolution, '{note}', to_jsonb($2::text)) END,
              resolved_at = coalesce(resolved_at, now()),
              status = CASE WHEN status = 'OPEN' THEN 'DISMISSED' ELSE status END
        WHERE comment_id = ANY($1::uuid[]) AND (status = 'OPEN' OR jsonb_typeof(resolution->'note') = 'string') RETURNING id`,
      [ids, COMMENT_MARK],
    );
    return { comments: ids.length, commentEdits: edits.length, reviewItems: reviews.length };
  }

  /** The database clock decides, never the caller's date: deleting a valid key would let a retry record a payment twice. */
  async deleteExpiredKeys(tx: Tx): Promise<{ cutoff: Date; affected: number }> {
    const r = await queryOne(
      tx,
      z.object({ cutoff: z.date(), affected: z.number() }),
      // Two erasures have each changed their own stored answers by now, so neither may wait for a key of the other.
      `WITH old AS MATERIALIZED (SELECT id FROM idempotency_keys WHERE expires_at < now() FOR UPDATE SKIP LOCKED),
            gone AS (DELETE FROM idempotency_keys k USING old WHERE k.id = old.id RETURNING 1)
       SELECT now() AS cutoff, (SELECT count(*)::int FROM gone) AS affected`,
      [],
    );
    if (!r) throw new Error('expired key deletion returned no row');
    return r;
  }

  async redactWebhooksBefore(tx: Tx, cutoff: Date): Promise<number> {
    return (
      await queryMany(
        tx,
        z.object({ id: z.string() }),
        `UPDATE webhook_events SET payload = '{"redacted": true}'::jsonb, redacted_at = now() WHERE received_at < $1 AND redacted_at IS NULL RETURNING id`,
        [cutoff],
      )
    ).length;
  }

  async redactMessagesBefore(tx: Tx, cutoff: Date, bodyEnc: string): Promise<number> {
    return (
      await queryMany(tx, z.object({ id: z.string() }), 'UPDATE messages SET body_enc = $2, redacted_at = now() WHERE created_at < $1 AND redacted_at IS NULL RETURNING id', [
        cutoff,
        bodyEnc,
      ])
    ).length;
  }

  async recordRetention(tx: Tx, r: { tenantId: string; category: RetentionCategory; cutoff: Date; affected: number; policyVersion: number | null }): Promise<void> {
    await execute(tx, 'INSERT INTO data_retention_records (tenant_id, category, cutoff, affected, policy_version) VALUES ($1, $2, $3, $4, $5)', [
      r.tenantId,
      r.category,
      r.cutoff,
      r.affected,
      r.policyVersion,
    ]);
  }

  async recordDsr(
    tx: Tx,
    r: {
      tenantId: string;
      customerId: string;
      kind: 'EXPORT' | 'ERASE';
      status: 'COMPLETED' | 'REFUSED';
      refusalReason: string | null;
      summary: Record<string, number>;
      requestedBy: string;
    },
  ): Promise<string> {
    const row = await queryOne(
      tx,
      z.object({ id: z.string() }),
      'INSERT INTO dsr_requests (tenant_id, customer_id, kind, status, refusal_reason, summary, requested_by) VALUES ($1, $2, $3, $4, $5, $6::jsonb, $7) RETURNING id',
      [r.tenantId, r.customerId, r.kind, r.status, r.refusalReason, JSON.stringify(r.summary), r.requestedBy],
    );
    if (!row) throw new Error('dsr insert returned no id');
    return row.id;
  }
}
