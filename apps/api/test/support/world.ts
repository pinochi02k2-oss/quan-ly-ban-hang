import { randomBytes } from 'node:crypto';
import type pg from 'pg';
import type { TenantEntityKind } from '../../src/shared/interface/decorators';
import { addMember, createUser, provisionTenant } from '../../src/modules/tenancy/infrastructure/provisioning';
import { insertChangeRequest } from './change-request-rows';

export interface TestUser {
  id: string;
  email: string;
  password: string;
  membershipId: string;
  totpSecret?: Buffer;
}

export interface TestTenant {
  id: string;
  slug: string;
  owner: TestUser;
  staff: TestUser;
  admin: TestUser;
}

export interface World {
  a: TestTenant;
  b: TestTenant;
  /** Tenant B entity ids by kind — what tenant A must never be able to reach. */
  bEntities: Record<TenantEntityKind, string[]>;
  /** Strings that must never appear in any response to a tenant A caller. */
  bIdentifiers: string[];
}

async function makeUser(admin: pg.Pool, name: string, sfx: string): Promise<Omit<TestUser, 'membershipId'>> {
  const email = `${name}.${sfx}@example.test`;
  const password = `Pw-${randomBytes(9).toString('base64url')}`;
  const id = await createUser(admin, { email, displayName: `${name} ${sfx}`, password });
  return { id, email, password };
}

/** One more member of a shop, who has these roles from the start. */
export async function addShopMember(admin: pg.Pool, tenantId: string, name: string, roleCodes: string[]): Promise<TestUser> {
  const u = await makeUser(admin, name, randomBytes(3).toString('hex'));
  return { ...u, membershipId: await addMember(admin, { tenantId, userId: u.id, roleCodes }) };
}

async function makeTenant(admin: pg.Pool, prefix: string, sfx: string, schemaBefore0054 = false): Promise<TestTenant> {
  const slug = `${prefix}-${sfx}`;
  const ownerU = await makeUser(admin, `owner-${prefix}`, sfx);
  const id = await provisionTenant(admin, { slug, name: `Tenant ${slug}`, ownerUserId: ownerU.id });
  const ownerMid = (await admin.query('SELECT id FROM tenant_members WHERE tenant_id = $1 AND user_id = $2', [id, ownerU.id])).rows[0].id;
  const staffU = await makeUser(admin, `staff-${prefix}`, sfx);
  const staffMid = await addMember(admin, { tenantId: id, userId: staffU.id, roleCodes: ['order_staff'], schemaBefore0054 });
  const adminU = await makeUser(admin, `admin-${prefix}`, sfx);
  const adminMid = await addMember(admin, { tenantId: id, userId: adminU.id, roleCodes: ['shop_admin'], schemaBefore0054 });
  return {
    id,
    slug,
    owner: { ...ownerU, membershipId: ownerMid },
    staff: { ...staffU, membershipId: staffMid },
    admin: { ...adminU, membershipId: adminMid },
  };
}

export async function createWorld(admin: pg.Pool, label: string, opts: { schemaBefore0054?: boolean } = {}): Promise<World> {
  const sfx = `${label}-${randomBytes(3).toString('hex')}`;
  const a = await makeTenant(admin, 'a', sfx, opts.schemaBefore0054);
  const b = await makeTenant(admin, 'b', sfx, opts.schemaBefore0054);
  const bRoles = (await admin.query<{ id: string }>('SELECT id FROM roles WHERE tenant_id = $1', [b.id])).rows.map((r) => r.id);
  const bAuthorization = (
    await admin.query<{ id: string }>(
      `INSERT INTO service_authorizations (tenant_id, scopes, valid_until, terms_version, granted_by)
       VALUES ($1, '{orders.read}', now() + interval '30 days', 'test-v1', $2) RETURNING id`,
      [b.id, b.owner.id],
    )
  ).rows[0]!.id;
  const bProduct = (await admin.query<{ id: string }>("INSERT INTO products (tenant_id, name) VALUES ($1, 'B secret product') RETURNING id", [b.id])).rows[0]!.id;
  const bVariant = (
    await admin.query<{ id: string }>("INSERT INTO product_variants (tenant_id, product_id, sku, price) VALUES ($1, $2, $3, 99000) RETURNING id", [b.id, bProduct, `B-${sfx}`])
  ).rows[0]!.id;
  const bCustomer = (await admin.query<{ id: string }>("INSERT INTO customers (tenant_id, display_name) VALUES ($1, 'B secret customer') RETURNING id", [b.id])).rows[0]!.id;
  const bAddress = (
    await admin.query<{ id: string }>(
      `INSERT INTO customer_addresses (tenant_id, customer_id, recipient_name, phone_enc, phone_hmac, province_code, ward_code, line_enc)
       VALUES ($1, $2, 'B recipient', 'v1.x.y.z', repeat('0', 64), '01', '00001', 'v1.x.y.z') RETURNING id`,
      [b.id, bCustomer],
    )
  ).rows[0]!.id;
  // One statement, so one transaction: a line is stored together with its order, or the order needs a higher version (0063).
  const { order: bOrder, item: bOrderItem } = (
    await admin.query<{ order: string; item: string }>(
      `WITH o AS (INSERT INTO orders (tenant_id, customer_id, source, notes) VALUES ($1, $2, 'MANUAL', 'B secret order') RETURNING id)
       INSERT INTO order_items (tenant_id, order_id, variant_id, sku, product_name, quantity, unit_price, status)
         SELECT $1, o.id, $3, 'B-SKU', 'B secret product', 1, 99000, 'WAITLISTED' FROM o RETURNING order_id AS "order", id AS item`,
      [b.id, bCustomer, bVariant],
    )
  ).rows[0]!;
  const bPayment = (
    await admin.query<{ id: string }>(
      "INSERT INTO payment_transactions (tenant_id, order_id, customer_id, amount, method, type, purpose, occurred_at, recorded_by) VALUES ($1, $2, $3, 50000, 'CASH', 'PAYMENT', 'DEPOSIT', now(), $4) RETURNING id",
      [b.id, bOrder, bCustomer, b.owner.id],
    )
  ).rows[0]!.id;
  const bSocial = (
    await admin.query<{ id: string }>(
      "INSERT INTO social_accounts (tenant_id, platform, external_id, display_name, is_simulated) VALUES ($1, 'MANUAL', $2, 'B secret page', false) RETURNING id",
      [b.id, `b-page-${sfx}`],
    )
  ).rows[0]!.id;
  const bLive = (
    await admin.query<{ id: string }>("INSERT INTO livestreams (tenant_id, social_account_id, title) VALUES ($1, $2, 'B secret live') RETURNING id", [b.id, bSocial])
  ).rows[0]!.id;
  const bComment = (
    await admin.query<{ id: string }>(
      "INSERT INTO live_comments (tenant_id, livestream_id, platform, platform_comment_id, author_platform_id, author_name, raw_text, ordering_source) VALUES ($1, $2, 'MANUAL', $3, 'b-author', 'B secret author', 'B secret comment', 'ARRIVAL') RETURNING id",
      [b.id, bLive, `b-c-${sfx}`],
    )
  ).rows[0]!.id;
  const bReview = (
    await admin.query<{ id: string }>("INSERT INTO review_queue_items (tenant_id, kind, comment_id, reasons) VALUES ($1, 'COMMENT_PARSE', $2, '{UNKNOWN_CODE}') RETURNING id", [b.id, bComment])
  ).rows[0]!.id;
  const bRun = (
    await admin.query<{ id: string }>(
      "INSERT INTO reconciliation_runs (tenant_id, source, format, filename, file_sha256, line_count, credit_count, proposed_count, duplicate_count, uploaded_by) VALUES ($1, 'BANK_STATEMENT', 'GENERIC_CSV', 'b-secret.csv', repeat('b', 64), 1, 1, 0, 0, $2) RETURNING id",
      [b.id, b.owner.id],
    )
  ).rows[0]!.id;
  const bRecItem = (
    await admin.query<{ id: string }>(
      "INSERT INTO reconciliation_items (tenant_id, run_id, line_no, line_key, amount, occurred_at, description, status) VALUES ($1, $2, 2, $3, 1000, now(), 'B secret transfer', 'UNMATCHED') RETURNING id",
      [b.id, bRun, `ref:b-${sfx}`],
    )
  ).rows[0]!.id;
  const bPolicy = (
    await admin.query<{ id: string }>(
      `INSERT INTO automation_policies (tenant_id, key, version, value, reason, proposed_by) VALUES ($1, 'shipping_fee', 1, '{"collectFromRecipient": true, "appliesTo": "UNPAID_ONLY"}', 'B secret policy', $2) RETURNING id`,
      [b.id, b.owner.id],
    )
  ).rows[0]!.id;
  const bRunRow = (
    await admin.query<{ id: string }>("INSERT INTO consolidation_runs (tenant_id, livestream_id, run_no, trigger, status, completed_at) VALUES ($1, $2, 1, 'MANUAL', 'COMPLETED', now()) RETURNING id", [b.id, bLive])
  ).rows[0]!.id;
  const bBatch = (await admin.query<{ id: string }>('INSERT INTO order_export_batches (tenant_id, livestream_id, run_id) VALUES ($1, $2, $3) RETURNING id', [b.id, bLive, bRunRow])).rows[0]!.id;
  const bVersion = (
    await admin.query<{ id: string }>(
      "INSERT INTO order_export_versions (tenant_id, batch_id, version_no, content_hash, calc_version, order_count, order_ids) VALUES ($1, $2, 1, repeat('c', 64), 'FIN-1', 0, '{}') RETURNING id",
      [b.id, bBatch],
    )
  ).rows[0]!.id;
  const bKey = `t/${b.id}/exports/${bBatch}/${bVersion}/shop-summary.xlsx`;
  await admin.query("INSERT INTO stored_files (tenant_id, storage_key, content, sha256, byte_size) VALUES ($1, $2, 'B secret file', repeat('d', 64), 13)", [b.id, bKey]);
  const bFile = (
    await admin.query<{ id: string }>(
      "INSERT INTO export_files (tenant_id, version_id, kind, storage_key, sha256, byte_size, row_count) VALUES ($1, $2, 'SHOP_SUMMARY', $3, repeat('d', 64), 13, 0) RETURNING id",
      [b.id, bVersion, bKey],
    )
  ).rows[0]!.id;
  const bNotification = (
    await admin.query<{ id: string }>(
      "INSERT INTO notifications (tenant_id, recipient_user_id, kind, title, body, link, entity_type, entity_id, source_event_id) VALUES ($1, $2, 'APPROVAL_REQUIRED', 'B secret notice', 'B secret notice body', NULL, 'export_version', $3, gen_random_uuid()) RETURNING id",
      [b.id, b.owner.id, bVersion],
    )
  ).rows[0]!.id;
  const bShipping = (
    await admin.query<{ id: string }>(
      "INSERT INTO shipping_accounts (tenant_id, carrier_code, display_name, is_simulated, pickup_enc, pickup_province, pickup_ward, created_by) VALUES ($1, 'GHN', 'B secret shipping', true, 'v1.x', '01', '00004', $2) RETURNING id",
      [b.id, b.owner.id],
    )
  ).rows[0]!.id;
  // A minimal approved-and-shipped chain for tenant B, built through the guarded path (every trigger on).
  await admin.query('UPDATE order_export_batches SET current_version_id = $2 WHERE id = $1', [bBatch, bVersion]);
  const bExportItem = (
    await admin.query<{ id: string }>(
      "INSERT INTO order_export_items (tenant_id, version_id, position, order_id, order_version, order_ref, merchandise_total, verified_deposits, net_verified_paid, outstanding_merchandise, final_cod, payment_status, blocks_submission, calc_version, address_result, exception_codes, reason_codes, row_enc, item_hash) VALUES ($1, $2, 1, $3, 1, 'B-REF', 0, 0, 0, 0, 0, 'UNPAID', false, 'FIN-1', 'VALID', '{}', '{}', 'v1.x', repeat('e', 64)) RETURNING id",
      [b.id, bVersion, bOrder],
    )
  ).rows[0]!.id;
  await admin.query("UPDATE order_export_versions SET status = 'PENDING_APPROVAL' WHERE id = $1", [bVersion]);
  const bRequest = (await admin.query<{ id: string }>('INSERT INTO order_approval_requests (tenant_id, batch_id, version_id) VALUES ($1, $2, $3) RETURNING id', [b.id, bBatch, bVersion])).rows[0]!.id;
  const bDecision = (
    await admin.query<{ id: string }>(
      "INSERT INTO approval_decisions (tenant_id, request_id, export_batch_id, export_version_id, version_no, decision, resulting_status, approved_by, actor_kind, sod_waived, content_hash_seen, financial_snapshot, idempotency_key) VALUES ($1, $2, $3, $4, 1, 'APPROVE_ALL', 'APPROVED', $5, 'shop_user', false, repeat('c', 64), '{}', 'b-key') RETURNING id",
      [b.id, bRequest, bBatch, bVersion, b.owner.id],
    )
  ).rows[0]!.id;
  const bApprovalItem = (await admin.query<{ id: string }>("INSERT INTO approval_items (tenant_id, decision_id, version_id, export_item_id, order_id, outcome) VALUES ($1, $2, $3, $4, $5, 'APPROVED') RETURNING id", [b.id, bDecision, bVersion, bExportItem, bOrder])).rows[0]!.id;
  await admin.query("UPDATE order_approval_requests SET status = 'DECIDED', closed_at = now() WHERE id = $1", [bRequest]);
  await admin.query("UPDATE order_export_versions SET status = 'APPROVED' WHERE id = $1", [bVersion]);
  const bResult = (
    await admin.query<{ id: string }>(
      "INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, cod_accepted, waybill, is_simulated) VALUES ($1, $2, $3, $4, $5, $6, $7, 'GHN', 'LSC-B', 'SUCCEEDED', 0, 0, 'SIMGHNB000000001', true) RETURNING id",
      [b.id, bApprovalItem, bDecision, bVersion, bExportItem, bOrder, bShipping],
    )
  ).rows[0]!.id;
  const bShipment = (
    await admin.query<{ id: string }>(
      "INSERT INTO shipments (tenant_id, result_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated) VALUES ($1, $2, $3, $4, $5, $6, 'GHN', 'SIMGHNB000000001', 0, true) RETURNING id",
      [b.id, bResult, bVersion, bExportItem, bOrder, bShipping],
    )
  ).rows[0]!.id;
  const bShipmentException = (
    await admin.query<{ id: string }>("INSERT INTO shipment_exceptions (tenant_id, shipment_id, kind, detail, dedupe_key) VALUES ($1, $2, 'UNKNOWN_CARRIER_STATUS', $3::jsonb, 'b') RETURNING id", [b.id, bShipment, JSON.stringify({ raw: 'B secret status' })])
  ).rows[0]!.id;
  // A migration test builds the world on an older schema, which has no exceptions on a carrier row yet (0051), nor change requests (0065).
  const { has0051, has0065 } = (await admin.query<{ has0051: boolean; has0065: boolean }>("SELECT to_regclass('public.carrier_result_exceptions') IS NOT NULL AS has0051, to_regclass('public.order_change_requests') IS NOT NULL AS has0065")).rows[0]!;
  const bCodExceptions = has0051
    ? (await admin.query<{ id: string }>("INSERT INTO carrier_result_exceptions (tenant_id, result_id, order_id, kind, detail, dedupe_key) VALUES ($1, $2, $3, 'POST_SUBMISSION_FINANCIAL_CHANGE', '{}', 'b') RETURNING id", [b.id, bResult, bOrder])).rows.map((r) => r.id)
    : [];
  const bRemitKey = `t/${b.id}/cod-remittances/${'f'.repeat(64)}.csv`;
  await admin.query("INSERT INTO stored_files (tenant_id, storage_key, content, sha256, byte_size) VALUES ($1, $2, 'B secret remit', repeat('f', 64), 14)", [b.id, bRemitKey]);
  const bRemittance = (
    await admin.query<{ id: string }>(
      "INSERT INTO cod_remittance_runs (tenant_id, carrier_code, format, filename, file_sha256, storage_key, line_count, matched_count, difference_count, review_count, total_collected, total_fees, total_net, uploaded_by) VALUES ($1, 'GHN', 'GENERIC_CSV', 'b-secret-remit.csv', repeat('f', 64), $2, 0, 0, 0, 0, 0, 0, 0, $3) RETURNING id",
      [b.id, bRemitKey, b.owner.id],
    )
  ).rows[0]!.id;
  const bAiRequest = (
    await admin.query<{ id: string }>(
      "INSERT INTO ai_requests (tenant_id, task, provider, prompt_version, input_sha256, outcome, subject_type, subject_id, is_simulated) VALUES ($1, 'extractOrderIntent', 'simulated', 'order-intent-v1', repeat('a', 64), 'REVIEW', 'live_comment', gen_random_uuid(), true) RETURNING id",
      [b.id],
    )
  ).rows[0]!.id;
  const bAiReview = (
    await admin.query<{ id: string }>(
      "INSERT INTO ai_review_items (tenant_id, request_id, task, subject_type, subject_id, proposal, confidence, reason) VALUES ($1, $2, 'extractOrderIntent', 'live_comment', gen_random_uuid(), $3::jsonb, 0.7, 'LOW_CONFIDENCE') RETURNING id",
      [b.id, bAiRequest, JSON.stringify({ note: 'B secret proposal' })],
    )
  ).rows[0]!.id;
  const bTemplate = (
    await admin.query<{ id: string }>(
      "INSERT INTO message_templates (tenant_id, key, version, purpose, risk, body, variables, created_by) VALUES ($1, 'b_secret', 1, 'ORDER_UPDATES', 'LOW', 'B secret template', '{}', $2) RETURNING id",
      [b.id, b.owner.id],
    )
  ).rows[0]!.id;
  const bMessage = (
    await admin.query<{ id: string }>(
      "INSERT INTO messages (tenant_id, customer_id, template_id, purpose, contact_channel, delivery, body_enc, drafted_by, is_simulated) VALUES ($1, $2, $3, 'ORDER_UPDATES', 'ZALO', 'CLIPBOARD', 'v1.bsecret', $4, false) RETURNING id",
      [b.id, bCustomer, bTemplate, b.owner.id],
    )
  ).rows[0]!.id;
  await admin.query("INSERT INTO customer_risk_events (tenant_id, customer_id, kind, source_type, source_ref, reason, occurred_at, recorded_by) VALUES ($1, $2, 'UNREACHABLE_CONFIRMATION', 'MANUAL', 'manual:b', 'B secret risk', now(), $3)", [b.id, bCustomer, b.owner.id]);
  const bFollowUp = (await admin.query<{ id: string }>('INSERT INTO shipment_followups (tenant_id, shipment_id) VALUES ($1, $2) RETURNING id', [b.id, bShipment])).rows[0]!.id;
  await admin.query("INSERT INTO followup_attempts (tenant_id, followup_id, level, kind, channel, message, is_simulated) VALUES ($1, $2, 1, 'MESSAGE', 'carrier:GHN', 'B secret followup', true)", [b.id, bFollowUp]);
  const bChangeRequests = has0065 ? [await insertChangeRequest(admin, { resultId: bResult, requestedBy: b.staff.id, reason: 'B secret change' })] : [];
  const bUsers = [b.owner, b.staff, b.admin];
  return {
    a,
    b,
    bEntities: { membership: bUsers.map((u) => u.membershipId), role: bRoles, service_authorization: [bAuthorization], product: [bProduct], variant: [bVariant], customer: [bCustomer], address: [bAddress], order: [bOrder], order_item: [bOrderItem], payment: [bPayment], social_account: [bSocial], livestream: [bLive], review_item: [bReview], reconciliation_run: [bRun], reconciliation_item: [bRecItem], policy_version: [bPolicy], export_batch: [bBatch], export_version: [bVersion], export_file: [bFile], notification: [bNotification], shipping_account: [bShipping], shipment: [bShipment], shipment_exception: [bShipmentException], cod_exception: bCodExceptions, cod_remittance: [bRemittance], ai_review: [bAiReview], message: [bMessage], shipment_followup: [bFollowUp], carrier_result: [bResult], order_change_request: bChangeRequests },
    bIdentifiers: [b.id, b.slug, ...bUsers.flatMap((u) => [u.id, u.email, u.membershipId]), ...bRoles, bAuthorization, bProduct, bVariant, 'B secret product', bCustomer, bAddress, 'B secret customer', bOrder, bOrderItem, 'B secret order', bPayment, bSocial, 'B secret page', bLive, 'B secret live', bReview, 'B secret comment', 'B secret author', bRun, bRecItem, 'B secret transfer', 'b-secret.csv', bPolicy, 'B secret policy', bBatch, bVersion, bFile, 'B secret file', bNotification, 'B secret notice', bShipping, 'B secret shipping', bShipment, 'SIMGHNB000000001', bShipmentException, 'B secret status', bRemittance, 'b-secret-remit.csv', bAiReview, 'B secret proposal', bTemplate, bMessage, 'B secret template', 'B secret risk', bFollowUp, 'B secret followup', ...bChangeRequests, 'B secret change'],
  };
}
