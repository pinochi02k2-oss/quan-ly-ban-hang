import { notSecondaryShipment } from '../../../shared/infrastructure/db/secondary-shipment';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { PrivacyRepository, type CustomerExportRows, type RetentionCategory } from '../application/privacy';

const COMMENT_MARK = '[đã xoá]';
const AUTHOR_MARK = '[ẩn]';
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
    const payments = await queryMany(
      tx,
      z.object({ orderId: z.string(), amount: z.string(), method: z.string(), status: z.string(), occurredAt: z.date() }),
      'SELECT order_id AS "orderId", amount::text, method, status, occurred_at AS "occurredAt" FROM payment_transactions WHERE customer_id = $1 ORDER BY occurred_at',
      p,
    );
    const comments = await queryMany(
      tx,
      z.object({ rawText: z.string(), authorName: z.string(), receivedAt: z.date(), redactedAt: z.date().nullable() }),
      'SELECT raw_text AS "rawText", author_name AS "authorName", received_at AS "receivedAt", redacted_at AS "redactedAt" FROM live_comments WHERE customer_id = $1 ORDER BY received_at',
      p,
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
      orders: orderRows.map((o) => ({ ...o, items: items.filter((i) => i.orderId === o.id).map(({ orderId: _o, ...i }) => i) })),
      payments,
      comments,
      messages,
      riskEvents,
    };
  }

  async openOrders(tx: Tx, customerId: string): Promise<number> {
    const r = await queryOne(
      tx,
      z.object({ n: z.number() }),
      `SELECT count(*)::int AS n FROM orders o
        WHERE o.customer_id = $1 AND o.status <> 'CANCELLED'
          AND NOT EXISTS (SELECT 1 FROM shipments s WHERE s.order_id = o.id AND s.status IN ${FINAL_SHIPMENT} AND ${notSecondaryShipment('s')})`, // ADR-016 K-7
      [customerId],
    );
    return r?.n ?? 0;
  }

  shipSnapshots(tx: Tx, customerId: string): Promise<{ orderId: string; provinceCode: string; wardCode: string }[]> {
    return queryMany(
      tx,
      z.object({ orderId: z.string(), provinceCode: z.string(), wardCode: z.string() }),
      'SELECT id AS "orderId", ship_province_code AS "provinceCode", ship_ward_code AS "wardCode" FROM orders WHERE customer_id = $1 AND ship_address_enc IS NOT NULL',
      [customerId],
    );
  }

  async addressIds(tx: Tx, customerId: string): Promise<string[]> {
    return (await queryMany(tx, z.object({ id: z.string() }), 'SELECT id FROM customer_addresses WHERE customer_id = $1', [customerId])).map((r) => r.id);
  }

  async erase(
    tx: Tx,
    p: {
      customerId: string;
      addresses: { id: string; phoneEnc: string; phoneHmac: string; lineEnc: string }[];
      orders: { orderId: string; shipAddressEnc: string }[];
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
    for (const o of p.orders) out.orderAddresses += await count('UPDATE orders SET ship_address_enc = $2, ship_phone_hmac = NULL WHERE id = $1', [o.orderId, o.shipAddressEnc]);
    out.identities = await count(
      "UPDATE customer_identities SET platform_user_id = 'erased:' || id, display_name = NULL, redacted_at = now() WHERE customer_id = $1 AND redacted_at IS NULL",
      [c],
    );
    out.webhookPayloads = await count(
      `UPDATE webhook_events SET payload = '{"redacted": true}'::jsonb, redacted_at = now()
        WHERE redacted_at IS NULL AND id IN (SELECT webhook_event_id FROM live_comments WHERE customer_id = $1 AND webhook_event_id IS NOT NULL)`,
      [c],
    );
    out.comments = await count('UPDATE live_comments SET raw_text = $2, author_name = $3, redacted_at = now() WHERE customer_id = $1 AND redacted_at IS NULL', [
      c,
      COMMENT_MARK,
      AUTHOR_MARK,
    ]);
    out.messages = await count('UPDATE messages SET body_enc = $2, redacted_at = now() WHERE customer_id = $1 AND redacted_at IS NULL', [c, p.messageBodyEnc]);
    out.riskReasons = await count('UPDATE customer_risk_events SET reason = NULL, redacted_at = now() WHERE customer_id = $1 AND redacted_at IS NULL', [c]);
    out.customer = await count(
      "UPDATE customers SET display_name = 'Khách đã xoá', phone_enc = NULL, phone_hmac = NULL, note = NULL, status = 'archived', erased_at = now(), version = version + 1 WHERE id = $1 AND erased_at IS NULL",
      [c],
    );
    return out;
  }

  async redactCommentsBefore(tx: Tx, cutoff: Date): Promise<number> {
    return (
      await queryMany(
        tx,
        z.object({ id: z.string() }),
        'UPDATE live_comments SET raw_text = $2, author_name = $3, redacted_at = now() WHERE received_at < $1 AND redacted_at IS NULL RETURNING id',
        [cutoff, COMMENT_MARK, AUTHOR_MARK],
      )
    ).length;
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
