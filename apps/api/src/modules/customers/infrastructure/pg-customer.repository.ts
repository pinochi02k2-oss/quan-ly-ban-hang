import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { conflict } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import {
  CustomerRepository,
  type AddressRow,
  type ConsentRow,
  type CustomerRow,
  type CustomerStatus,
  type IdentityPlatform,
  type IdentityRow,
  type NewAddressRow,
  type SealedPhone,
} from '../application/ports';

const status = z.enum(['active', 'archived']);
const customerRow: z.ZodType<CustomerRow> = z.object({
  id: z.string(),
  displayName: z.string(),
  phoneEnc: z.string().nullable(),
  note: z.string().nullable(),
  status,
  version: z.number().int(),
  createdAt: z.date(),
  updatedAt: z.date(),
});
const identityRow: z.ZodType<IdentityRow> = z.object({
  id: z.string(),
  customerId: z.string(),
  platform: z.enum(['FACEBOOK_PAGE', 'TIKTOK', 'MANUAL']),
  platformUserId: z.string(),
  displayName: z.string().nullable(),
  createdAt: z.date(),
});
const addressRow: z.ZodType<AddressRow> = z.object({
  id: z.string(),
  customerId: z.string(),
  recipientName: z.string(),
  phoneEnc: z.string(),
  provinceCode: z.string(),
  districtCode: z.string().nullable(),
  wardCode: z.string(),
  lineEnc: z.string(),
  validationStatus: z.enum(['unverified', 'valid', 'invalid', 'needs_review']),
  isDefault: z.boolean(),
  status,
  version: z.number().int(),
});

const consentRow: z.ZodType<ConsentRow> = z.object({
  id: z.string(),
  purpose: z.enum(['ORDER_UPDATES', 'MARKETING']),
  channel: z.enum(['MESSENGER', 'ZALO', 'SMS', 'PHONE', 'EMAIL']),
  action: z.enum(['GRANTED', 'WITHDRAWN']),
  noticeVersion: z.string(),
  evidenceRef: z.string().nullable(),
  recordedBy: z.string(),
  recordedAt: z.date(),
});

const CUSTOMER_SELECT = `SELECT id, display_name AS "displayName", phone_enc AS "phoneEnc", note, status, version,
  created_at AS "createdAt", updated_at AS "updatedAt" FROM customers`;
const IDENTITY_SELECT = `SELECT id, customer_id AS "customerId", platform, platform_user_id AS "platformUserId",
  display_name AS "displayName", created_at AS "createdAt" FROM customer_identities`;
const ADDRESS_SELECT = `SELECT id, customer_id AS "customerId", recipient_name AS "recipientName", phone_enc AS "phoneEnc",
  province_code AS "provinceCode", district_code AS "districtCode", ward_code AS "wardCode", line_enc AS "lineEnc",
  validation_status AS "validationStatus", is_default AS "isDefault", status, version FROM customer_addresses`;

const idRow = z.object({ id: z.string() });

function pgCode(err: unknown): string | undefined {
  return typeof err === 'object' && err !== null && 'code' in err && typeof err.code === 'string' ? err.code : undefined;
}

/** LIKE pattern for a user-supplied substring, with %, _ and \ escaped. */
const containsPattern = (s: string) => `%${s.replace(/[\\%_]/g, (c) => `\\${c}`)}%`;

@Injectable()
export class PgCustomerRepository extends CustomerRepository {
  async createCustomer(tx: Tx, p: { tenantId: string; displayName: string; phone: SealedPhone | null; note: string | null; createdBy: string | null }): Promise<string> {
    const r = await queryOne(
      tx,
      idRow,
      'INSERT INTO customers (tenant_id, display_name, phone_enc, phone_hmac, note, created_by) VALUES ($1, $2, $3, $4, $5, $6) RETURNING id',
      [p.tenantId, p.displayName, p.phone?.enc ?? null, p.phone?.hmac ?? null, p.note, p.createdBy],
    );
    if (!r) throw new Error('customer insert returned no id');
    return r.id;
  }

  async createFromPlatform(tx: Tx, p: { tenantId: string; displayName: string; platform: IdentityPlatform; platformUserId: string; createdBy: string | null }): Promise<string | undefined> {
    // The account first: when another transaction is storing it, this waits for that one and then stores nothing. The foreign key is
    // checked at the end of the statement, when the customer is there.
    const r = await queryOne(
      tx,
      idRow,
      `WITH linked AS (
         INSERT INTO customer_identities (tenant_id, customer_id, platform, platform_user_id, display_name)
         VALUES ($1, gen_random_uuid(), $2, $3, $4)
         ON CONFLICT (tenant_id, platform, platform_user_id) DO NOTHING
         RETURNING customer_id)
       INSERT INTO customers (tenant_id, id, display_name, created_by)
       SELECT $1, customer_id, $4, $5 FROM linked
       RETURNING id`,
      [p.tenantId, p.platform, p.platformUserId, p.displayName, p.createdBy],
    );
    return r?.id;
  }

  hold(tx: Tx, id: string, alone = false): Promise<{ erased: boolean } | undefined> {
    return queryOne(tx, z.object({ erased: z.boolean() }), `SELECT erased_at IS NOT NULL AS erased FROM customers WHERE id = $1 FOR ${alone ? 'NO KEY UPDATE' : 'KEY SHARE'}`, [id]);
  }

  async holdByIdentities(tx: Tx, identities: readonly { platform: IdentityPlatform; platformUserId: string }[]): Promise<string[]> {
    if (identities.length === 0) return [];
    const rows = await queryMany(
      tx,
      idRow,
      // A row that had to be waited for is checked again: an erasure that has finished meanwhile takes it out.
      `SELECT c.id FROM customers c
        WHERE c.erased_at IS NULL
          AND c.id IN (SELECT i.customer_id FROM unnest($1::text[], $2::text[]) AS p(platform, user_id)
                         JOIN customer_identities i ON i.platform = p.platform AND i.platform_user_id = p.user_id)
        ORDER BY c.id FOR KEY SHARE`,
      [identities.map((i) => i.platform), identities.map((i) => i.platformUserId)],
    );
    return rows.map((r) => r.id);
  }

  async findByIdentity(tx: Tx, { platform, platformUserId }: { platform: IdentityPlatform; platformUserId: string }): Promise<string | undefined> {
    return (await queryOne(tx, idRow, 'SELECT customer_id AS id FROM customer_identities WHERE platform = $1 AND platform_user_id = $2', [platform, platformUserId]))?.id;
  }

  getCustomer(tx: Tx, id: string): Promise<CustomerRow | undefined> {
    return queryOne(tx, customerRow, `${CUSTOMER_SELECT} WHERE id = $1`, [id]);
  }

  listCustomers(tx: Tx, p: { phoneHmac?: string; nameContains?: string; status?: CustomerStatus; limit: number }): Promise<CustomerRow[]> {
    return queryMany(
      tx,
      customerRow,
      `${CUSTOMER_SELECT}
        WHERE ($1::text IS NULL OR phone_hmac = $1)
          AND ($2::text IS NULL OR lower(display_name) LIKE lower($2))
          AND ($3::text IS NULL OR status = $3)
        ORDER BY updated_at DESC, id LIMIT $4`,
      [p.phoneHmac ?? null, p.nameContains ? containsPattern(p.nameContains) : null, p.status ?? null, p.limit],
    );
  }

  async updateCustomer(
    tx: Tx,
    id: string,
    expectedVersion: number,
    patch: { displayName?: string; phone?: SealedPhone | null; note?: string | null; status?: CustomerStatus },
  ): Promise<boolean> {
    const n = await execute(
      tx,
      `UPDATE customers SET display_name = coalesce($3, display_name),
              phone_enc = CASE WHEN $4::boolean THEN $5 ELSE phone_enc END,
              phone_hmac = CASE WHEN $4::boolean THEN $6 ELSE phone_hmac END,
              note = CASE WHEN $7::boolean THEN $8 ELSE note END,
              status = coalesce($9, status), version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2`,
      [
        id,
        expectedVersion,
        patch.displayName ?? null,
        patch.phone !== undefined,
        patch.phone?.enc ?? null,
        patch.phone?.hmac ?? null,
        patch.note !== undefined,
        patch.note ?? null,
        patch.status ?? null,
      ],
    );
    return n === 1;
  }

  async linkIdentity(tx: Tx, p: { tenantId: string; customerId: string; platform: IdentityPlatform; platformUserId: string; displayName: string | null }): Promise<string> {
    try {
      const r = await queryOne(
        tx,
        idRow,
        'INSERT INTO customer_identities (tenant_id, customer_id, platform, platform_user_id, display_name) VALUES ($1, $2, $3, $4, $5) RETURNING id',
        [p.tenantId, p.customerId, p.platform, p.platformUserId, p.displayName],
      );
      if (!r) throw new Error('identity insert returned no id');
      return r.id;
    } catch (err) {
      if (pgCode(err) === '23505') throw conflict('IDENTITY_ALREADY_LINKED', { platform: p.platform });
      throw err;
    }
  }

  async identitiesFor(tx: Tx, customerIds: string[]): Promise<IdentityRow[]> {
    if (customerIds.length === 0) return [];
    return queryMany(tx, identityRow, `${IDENTITY_SELECT} WHERE customer_id = ANY($1) ORDER BY created_at, id`, [customerIds]);
  }

  async addAddress(tx: Tx, p: NewAddressRow & { tenantId: string; customerId: string }): Promise<string> {
    const r = await queryOne(
      tx,
      idRow,
      `INSERT INTO customer_addresses (tenant_id, customer_id, recipient_name, phone_enc, phone_hmac, province_code, district_code, ward_code, line_enc, is_default)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10) RETURNING id`,
      [p.tenantId, p.customerId, p.recipientName, p.phone.enc, p.phone.hmac, p.provinceCode, p.districtCode, p.wardCode, p.lineEnc, p.isDefault],
    );
    if (!r) throw new Error('address insert returned no id');
    return r.id;
  }

  getAddress(tx: Tx, id: string): Promise<AddressRow | undefined> {
    return queryOne(tx, addressRow, `${ADDRESS_SELECT} WHERE id = $1`, [id]);
  }

  addressesFor(tx: Tx, customerId: string): Promise<AddressRow[]> {
    return queryMany(tx, addressRow, `${ADDRESS_SELECT} WHERE customer_id = $1 ORDER BY is_default DESC, status, created_at, id`, [customerId]);
  }

  async clearDefaultAddress(tx: Tx, customerId: string, exceptId?: string): Promise<void> {
    await execute(
      tx,
      `UPDATE customer_addresses SET is_default = false, version = version + 1, updated_at = now()
        WHERE customer_id = $1 AND is_default AND ($2::uuid IS NULL OR id <> $2)`,
      [customerId, exceptId ?? null],
    );
  }

  async updateAddress(
    tx: Tx,
    id: string,
    expectedVersion: number,
    patch: Partial<Omit<NewAddressRow, 'phone'>> & { phone?: SealedPhone; status?: CustomerStatus },
  ): Promise<boolean> {
    const n = await execute(
      tx,
      `UPDATE customer_addresses SET recipient_name = coalesce($3, recipient_name),
              phone_enc = coalesce($4, phone_enc), phone_hmac = coalesce($5, phone_hmac),
              province_code = coalesce($6, province_code),
              district_code = CASE WHEN $7::boolean THEN $8 ELSE district_code END,
              ward_code = coalesce($9, ward_code), line_enc = coalesce($10, line_enc),
              is_default = coalesce($11, is_default), status = coalesce($12, status),
              -- A changed location must be validated again (Phase 7).
              validation_status = CASE WHEN $6::text IS NOT NULL OR $9::text IS NOT NULL OR $10::text IS NOT NULL OR $7::boolean
                                       THEN 'unverified' ELSE validation_status END,
              version = version + 1, updated_at = now()
        WHERE id = $1 AND version = $2`,
      [
        id,
        expectedVersion,
        patch.recipientName ?? null,
        patch.phone?.enc ?? null,
        patch.phone?.hmac ?? null,
        patch.provinceCode ?? null,
        patch.districtCode !== undefined,
        patch.districtCode ?? null,
        patch.wardCode ?? null,
        patch.lineEnc ?? null,
        patch.isDefault ?? null,
        patch.status ?? null,
      ],
    );
    return n === 1;
  }

  async addConsent(tx: Tx, p: Omit<ConsentRow, 'id' | 'recordedAt'> & { tenantId: string; customerId: string }): Promise<string> {
    const r = await queryOne(
      tx,
      idRow,
      `INSERT INTO consent_records (tenant_id, customer_id, purpose, channel, action, notice_version, evidence_ref, recorded_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
      [p.tenantId, p.customerId, p.purpose, p.channel, p.action, p.noticeVersion, p.evidenceRef, p.recordedBy],
    );
    if (!r) throw new Error('consent insert returned no id');
    return r.id;
  }

  consentsFor(tx: Tx, customerId: string): Promise<ConsentRow[]> {
    return queryMany(
      tx,
      consentRow,
      `SELECT id, purpose, channel, action, notice_version AS "noticeVersion", evidence_ref AS "evidenceRef",
              recorded_by AS "recordedBy", recorded_at AS "recordedAt"
         FROM consent_records WHERE customer_id = $1 ORDER BY recorded_at DESC, id DESC`,
      [customerId],
    );
  }
}
