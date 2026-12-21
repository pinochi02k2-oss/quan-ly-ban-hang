import { createHash, randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { CreateBatchForRun } from '../src/modules/exports/application/versions';
import { ConsolidateLivestream } from '../src/modules/live/application/consolidation';
import { CheckPostSubmissionChange } from '../src/modules/shipping/application/tracking';
import { type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import { clientOrderCode } from '../src/modules/shipping/domain/carrier';
import { codNeedsAcknowledgement, nothingAtCarrier, unsettled } from '../src/modules/shipping/domain/late-waybill';
import { addMember, createUser } from '../src/modules/tenancy/infrastructure/provisioning';
import { totp } from '../src/shared/infrastructure/security/totp';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type TestUser, type World } from './support/world';

const PDF = Buffer.from('%PDF-1.4\n% keep evidence\n').toString('base64');
const ACTION = 'shipment_hold_resolve';
const KEEP = 'KEEP_LATE_WAYBILL';

/**
 * Keeping a late waybill (ADR-016 amendment of 2026-12-21, K-1 … K-8; migration 0055): `POST /orders/:id/hold-resolution/keep-late-waybill`
 * (`AdoptLateWaybill`). LWK-01, 02, 04 … 12, 14, 15 (part), 19 of TEST_STRATEGY §2.6. The source row R1 is written as the superuser,
 * through the real guards (DB-4/DB-6, R-12), as ONE-14 does; everything else goes through the API or the use cases.
 */
describe('keeping a late waybill (K-1 … K-8, 0055)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let ownerB: string;
  let socialId: string;
  let account: ShippingAccountRow;
  let resolver: TestUser;
  let resolverToken: string;

  const makeMember = async (name: string, roleCodes: string[]): Promise<TestUser> => {
    const sfx = randomBytes(3).toString('hex');
    const password = `Pw-${randomBytes(9).toString('base64url')}`;
    const id = await createUser(admin, { email: `${name}.${sfx}@example.test`, displayName: `${name} ${sfx}`, password });
    return { id, email: `${name}.${sfx}@example.test`, password, membershipId: await addMember(admin, { tenantId: world.a.id, userId: id, roleCodes }) };
  };
  const grant = async (membershipId: string, role: string) => {
    const g = await h.http().post(`/members/${membershipId}/dedicated-roles/grant`).set(bearer(owner)).send({ role, reason: 'đối soát' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
  };

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'lwk');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    ownerB = (await login(h, world.b.owner, world.b.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
    resolver = await makeMember('keeper', ['shop_manager']);
    await grant(resolver.membershipId, 'carrier_reconciliation_resolver');
    resolverToken = (await login(h, resolver, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const actor = () => ({ tenantId: world.a.id, userId: null });
  const W = () => `GHNL${randomUUID().replace(/-/g, '').slice(0, 10).toUpperCase()}`;
  const submit = (approvalItemId: string) => h.app.get(SubmitApprovedItem).execute(actor(), { approvalItemId, shippingAccountId: account.id });
  const count = async (sql: string, args: unknown[]) => (await admin.query<{ n: number }>(sql, args)).rows[0]!.n;

  const pendingBatch = async (live: string) => {
    const run = await h.app.get(ConsolidateLivestream).execute(actor(), live, 'MANUAL');
    const { batch } = await h.app.get(CreateBatchForRun).execute(actor(), { runId: run.id, livestreamId: live });
    const versionId = batch.currentVersionId!;
    await h.app.get(GenerateExportFiles).execute(actor(), versionId);
    await h.app.get(OpenApprovalRequest).execute(actor(), versionId);
    return { versionId, view: (await h.http().get(`/export-versions/${versionId}`).set(bearer(owner))).body as { contentHash: string; items: { orderId: string; exceptionCodes: string[]; ineligibleReasons: string[] }[] } };
  };
  /** approvedScenario (batch 1) and a second batch of the same livestream, approved before anything is sent: two versions of each order. */
  const twoBatches = async () => {
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
    const { versionId, view } = await pendingBatch(s.live);
    const d = await h.http().post(`/export-versions/${versionId}/approval-decisions`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_ALL', contentHashSeen: view.contentHash });
    expect(d.status, JSON.stringify(d.body)).toBe(201);
    const items = d.body.items as { id: string; orderId: string; outcome: string }[];
    return { s, b2: (orderId: string) => items.find((i) => i.orderId === orderId)! };
  };

  /**
   * A carrier row of an approval item, written through the real guards. `UNCERTAIN`: a possibly accepted send, then a verified
   * absence (E-1 … E-5), FAILED_FINAL; `NEVER_SENT`: a validation failure, FAILED_FINAL; `RETRYABLE_CLEAN`: FAILED_RETRYABLE, never
   * uncertain; `UNKNOWN`: an unsettled row. The client code is the real one, so a carrier lookup can find it.
   */
  const carrierRow = async (approvalItemId: string, kind: 'UNCERTAIN' | 'NEVER_SENT' | 'RETRYABLE_CLEAN' | 'UNKNOWN') => {
    const e = (await admin.query<{ export_item_id: string }>('SELECT export_item_id FROM approval_items WHERE id = $1', [approvalItemId])).rows[0]!;
    const code = clientOrderCode(world.a.id, e.export_item_id);
    const uncertain = kind === 'UNCERTAIN' || kind === 'UNKNOWN';
    const id = (
      await admin.query<{ id: string }>(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated, uncertain_at, last_sent_at)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, 'GHN', $3, 'REQUESTING', e.final_cod, true, ${uncertain ? "now() - interval '2 minutes'" : 'NULL'}, now() - interval '3 minutes'
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1 RETURNING id`,
        [approvalItemId, account.id, code],
      )
    ).rows[0]!.id;
    if (kind === 'UNCERTAIN') {
      await admin.query("UPDATE carrier_batch_results SET status = 'UNKNOWN_NEEDS_RECONCILIATION' WHERE id = $1", [id]);
      await admin.query("UPDATE carrier_batch_results SET status = 'FAILED_FINAL', absence_verified_at = now() WHERE id = $1", [id]);
    } else if (kind === 'UNKNOWN') await admin.query("UPDATE carrier_batch_results SET status = 'UNKNOWN_NEEDS_RECONCILIATION' WHERE id = $1", [id]);
    else if (kind === 'NEVER_SENT') await admin.query("UPDATE carrier_batch_results SET status = 'FAILED_FINAL', last_error_code = 'VALIDATION' WHERE id = $1", [id]);
    else await admin.query("UPDATE carrier_batch_results SET status = 'FAILED_RETRYABLE', last_error_code = 'HTTP_503' WHERE id = $1", [id]);
    return { id, code };
  };
  const report = async (orderId: string, waybill: string, token = owner) => {
    const r = await h.http().post(`/orders/${orderId}/hold-reports`).set(bearer(token)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'GHN', waybill, reason: 'hãng báo có vận đơn muộn' });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  };
  const challenge = async (token: string, orderId: string) => {
    h.clock.advance(16 * 60_000);
    const r = await h.http().post('/step-up/challenges').set(bearer(token)).send({ action: ACTION, targetType: 'order', targetId: orderId });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body.challengeId as string;
  };
  const post = (token: string, orderId: string, body: Record<string, unknown>, key: string = randomUUID()) =>
    h.http().post(`/orders/${orderId}/hold-resolution/keep-late-waybill`).set(bearer(token)).set('Idempotency-Key', key).send(body).then((r) => r);
  const keep = async (orderId: string, sourceResultId: string, waybill: string, over: Record<string, unknown> = {}, user = resolver, token = resolverToken) => {
    const challengeId = await challenge(token, orderId);
    return post(token, orderId, { challengeId, code: totp(user.totpSecret!, h.clock.now()), sourceResultId, carrierCode: 'GHN', waybill, reason: 'giữ vận đơn muộn, khách đã nhận hàng', evidence: { contentType: 'application/pdf', base64: PDF }, ...over });
  };
  const holdOf = async (orderId: string) => (await admin.query<{ state: string; case_no: number }>('SELECT state, case_no FROM order_holds WHERE order_id = $1', [orderId])).rows[0];
  const refusals = async (orderId: string) =>
    (await admin.query<{ data: { reason: string } }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'order.late_waybill_keep_refused' AND entity_id = $2::text ORDER BY seq", [world.a.id, orderId])).rows.map((r) => r.data.reason);
  const adoptions = (orderId: string) => count('SELECT count(*)::int AS n FROM late_waybill_adoptions WHERE order_id = $1', [orderId]);
  const carrierSnapshot = async (orderId: string) => (await admin.query('SELECT id, status, waybill, xmin::text AS x FROM carrier_batch_results WHERE order_id = $1 ORDER BY id', [orderId])).rows;
  /** The simulator knows the client code: a lookup answers FOUND with this waybill and COD. */
  const atCarrier = (code: string, waybill: string, cod: string) =>
    admin.query("INSERT INTO carrier_sim_orders (tenant_id, shipping_account_id, client_order_code, waybill, cod_amount, draft_hash) VALUES ($1, $2, $3, $4, $5::numeric, repeat('0', 64))", [world.a.id, account.id, code, waybill, cod]);

  /**
   * The keep written directly as the superuser, without any check of the use case, in one transaction acting as `userId`: the RESOLVED
   * event, the adoption, its shipment, the hold RESOLVED. Returns the database error message, or 'ok'. Used to show each database guard
   * of 0055 on its own (the "code check removed" half of LWK-05, 07, 09, 14, 15).
   */
  const dbKeep = async (p: { orderId: string; sourceResultId: string; waybill: string; userId: string; attested?: unknown[]; grade?: string; skip?: 'shipment' | 'hold' | 'event'; eventDecision?: string; acknowledged?: boolean }) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [world.a.id, p.userId]);
      const hold = (await c.query<{ id: string; case_no: number }>('SELECT id, case_no FROM order_holds WHERE order_id = $1', [p.orderId])).rows[0]!;
      const bytes = Buffer.from(`%PDF-1.4 ${randomUUID()}`);
      const sha = createHash('sha256').update(bytes).digest('hex');
      const key = `t/${world.a.id}/order-holds/${hold.id}/${hold.case_no}-${sha}.pdf`;
      await c.query('INSERT INTO stored_files (tenant_id, storage_key, content, sha256, byte_size) VALUES ($1, $2, $3, $4, $5)', [world.a.id, key, bytes, sha, bytes.length]);
      const ev = p.skip === 'event'
        ? (await c.query<{ id: string }>("SELECT id FROM order_hold_events WHERE hold_id = $1 ORDER BY created_at LIMIT 1", [hold.id])).rows[0]!.id
        : (await c.query<{ id: string }>(
            "INSERT INTO order_hold_events (tenant_id, hold_id, case_no, kind, actor_user_id, reason, detail, evidence_storage_key) VALUES ($1, $2, $3, 'RESOLVED', $4, 'db', $5::jsonb, $6) RETURNING id",
            [world.a.id, hold.id, hold.case_no, p.userId, JSON.stringify({ decision: p.eventDecision ?? KEEP }), key],
          )).rows[0]!.id;
      const adoption = (
        await c.query<{ id: string }>(
          `INSERT INTO late_waybill_adoptions (tenant_id, order_id, hold_id, case_no, resolved_event_id, source_result_id, source_attempts, source_last_sent_at, source_uncertain_at,
                                               source_absence_verified_at, version_id, export_item_id, shipping_account_id, carrier_code, waybill, cod_sent, cod_accepted, cod_accepted_source,
                                               live_final_cod, payment_review_required, cod_change_acknowledged, evidence_grade, evidence_storage_key, evidence_sha256, attested_cancelled, reason, resolved_by, is_simulated)
           SELECT r.tenant_id, r.order_id, $2, $3, $4, r.id, r.attempts, r.last_sent_at, r.uncertain_at, r.absence_verified_at, r.version_id, r.export_item_id, r.shipping_account_id, r.carrier_code,
                  $5, r.cod_sent, r.cod_sent, $9, NULL, false, $12, $6, $7, $8, $10::jsonb, 'db', $11, r.is_simulated
             FROM carrier_batch_results r WHERE r.id = $1 RETURNING id`,
          [p.sourceResultId, hold.id, hold.case_no, ev, p.waybill, p.grade ?? 'OPERATOR_STATEMENT', key, sha, p.grade === 'CARRIER_LOOKUP' ? 'CARRIER_LOOKUP' : 'COD_SENT_DEFAULT', JSON.stringify(p.attested ?? []), p.userId, p.acknowledged ?? true],
        )
      ).rows[0]!.id;
      if (p.skip !== 'shipment')
        await c.query(
          `INSERT INTO shipments (tenant_id, origin, adoption_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated)
           SELECT tenant_id, 'LATE_WAYBILL_ADOPTION', id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_accepted, is_simulated FROM late_waybill_adoptions WHERE id = $1`,
          [adoption],
        );
      if (p.skip !== 'hold') await c.query("UPDATE order_holds SET state = 'RESOLVED', resolved_at = clock_timestamp(), resolved_by = $2 WHERE id = $1", [hold.id, p.userId]);
      await c.query('COMMIT');
      return 'ok';
    } catch (e) {
      await c.query('ROLLBACK').catch(() => undefined);
      return (e as Error).message;
    } finally {
      c.release();
    }
  };

  /** S2: R1 FAILED_FINAL (possibly accepted, then a verified absence) on the paid order of batch 1, W1 reported by the owner. */
  const s2 = async () => {
    const t = await twoBatches();
    const r1 = await carrierRow(t.s.paid.id, 'UNCERTAIN');
    const w1 = W();
    await report(t.s.orders.paid, w1);
    return { ...t, r1, w1, orderId: t.s.orders.paid };
  };

  it('LWK-01 / LWK-10 / LWK-19 S2: one transaction writes the adoption, the shipment whose origin is the adoption (CREATED), the RESOLVED event KEEP_LATE_WAYBILL, the hold RESOLVED, the audit records and the outbox events; no carrier row is inserted or updated; no lookup hit grades OPERATOR_STATEMENT (unverified) and the verified absence is an incident', async () => {
    const { r1, w1, orderId } = await s2();
    const before = await carrierSnapshot(orderId);
    const r = await keep(orderId, r1.id, w1);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect(r.body).toMatchObject({ orderId, caseNo: 1, decision: KEEP, state: 'RESOLVED', evidenceGrade: 'OPERATOR_STATEMENT', evidenceVerified: false, codSent: '0', codAccepted: '0', codAcceptedSource: 'COD_SENT_DEFAULT', codAcceptedVerified: false, exceptionCode: null, absenceIncident: true });
    expect(await carrierSnapshot(orderId)).toEqual(before); // K-1: no carrier row inserted or updated (same rows, same xmin)
    expect(await holdOf(orderId)).toEqual({ state: 'RESOLVED', case_no: 1 });
    const a = (await admin.query('SELECT source_result_id, waybill, cod_sent::text, cod_accepted::text, evidence_grade, resolved_by, source_attempts, source_last_sent_at IS NOT NULL AS sent FROM late_waybill_adoptions WHERE order_id = $1', [orderId])).rows;
    expect(a).toEqual([{ source_result_id: r1.id, waybill: w1, cod_sent: '0', cod_accepted: '0', evidence_grade: 'OPERATOR_STATEMENT', resolved_by: resolver.id, source_attempts: expect.any(Number), sent: true }]);
    const sh = (await admin.query('SELECT id, origin, result_id, adoption_id, status, waybill, cod_amount::text FROM shipments WHERE order_id = $1', [orderId])).rows;
    expect(sh).toEqual([{ id: r.body.shipmentId, origin: 'LATE_WAYBILL_ADOPTION', result_id: null, adoption_id: r.body.adoptionId, status: 'CREATED', waybill: w1, cod_amount: '0' }]);
    const ev = (await admin.query("SELECT e.detail FROM order_hold_events e JOIN order_holds o ON o.id = e.hold_id WHERE o.order_id = $1 AND e.kind = 'RESOLVED'", [orderId])).rows;
    expect(ev).toEqual([{ detail: expect.objectContaining({ decision: KEEP, evidenceGrade: 'OPERATOR_STATEMENT', evidenceVerified: false, cancellationIsAttestation: true }) }]);
    const actions = (await admin.query<{ action: string }>('SELECT action FROM audit_logs WHERE tenant_id = $1 AND (entity_id = $2::text OR entity_id = $3::text OR entity_id = $4::text) AND actor_user_id = $5 ORDER BY seq', [world.a.id, orderId, r.body.shipmentId, r1.id, resolver.id])).rows.map((x) => x.action);
    expect(actions).toEqual(expect.arrayContaining(['order.hold_resolved', 'order.late_waybill_kept', 'shipment.created', 'carrier.absence_declaration_incident']));
    const topics = (await admin.query<{ topic: string }>("SELECT topic FROM outbox_events WHERE tenant_id = $1 AND payload->>'orderId' = $2", [world.a.id, orderId])).rows.map((x) => x.topic);
    expect(topics).toEqual(expect.arrayContaining(['order.hold_resolved', 'order.late_waybill_kept', 'carrier.absence_declaration_incident']));
    // LWK-19: the evidence file is stored with its hash; the read route re-hashes it.
    const resolvedEvent = (await h.http().get(`/orders/${orderId}/hold`).set(bearer(resolverToken))).body.events.find((x: { kind: string }) => x.kind === 'RESOLVED');
    expect(resolvedEvent.hasEvidence).toBe(true);
    // No external cancellation was ever recorded (K-4.4).
    expect(await count("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action LIKE 'shipping.external_cancellation%'", [world.a.id])).toBe(0);
  });

  it('LWK-02 K-2: after an adoption, SubmitApprovedItem refuses the order in another version, and the database refuses a new carrier row (API on GHN, imported on VTP)', async () => {
    const t = await twoBatches();
    const r1 = await carrierRow(t.s.paid.id, 'UNCERTAIN');
    const w1 = W();
    await report(t.s.orders.paid, w1);
    expect((await keep(t.s.orders.paid, r1.id, w1)).status).toBe(201);
    const other = t.b2(t.s.orders.paid).id; // batch 2: another version, approved, current, with no carrier row
    expect(await submit(other)).toEqual({ outcome: 'REFUSED', reason: 'ORDER_ALREADY_SUBMITTED' });
    const refusal = (await admin.query<{ data: Record<string, string> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'shipping.submission_refused' AND entity_id = $2 ORDER BY seq DESC LIMIT 1", [world.a.id, other])).rows[0]!.data;
    expect(refusal).toMatchObject({ reason: 'ORDER_ALREADY_SUBMITTED', detectedBy: 'ADOPTION' });
    const api = admin.query(
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated)
       SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, $2, 'GHN', $3, 'REQUESTING', e.final_cod, true FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
      [other, account.id, `X-${randomUUID().slice(0, 8)}`],
    );
    await expect(api).rejects.toMatchObject({ message: expect.stringMatching(/^K-2: no carrier row is created or restarted/) });
    const imported = admin.query(
      `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, cod_accepted, waybill, source, is_simulated)
       SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, NULL, 'VTP', $2, 'SUCCEEDED', e.final_cod, e.final_cod, $3, 'MANUAL_IMPORT', true
         FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
      [other, `Y-${randomUUID().slice(0, 8)}`, `VTP${randomUUID().slice(0, 8)}`],
    );
    await expect(imported).rejects.toMatchObject({ message: expect.stringMatching(/^K-2: no carrier row is created or restarted/) });
  });

  it('LWK-02 K-2: a restart into REQUESTING of a FAILED_RETRYABLE row of an adopted order is refused by the code and by the database', async () => {
    const t = await twoBatches();
    const r1 = await carrierRow(t.s.paid.id, 'UNCERTAIN');
    const other = t.b2(t.s.orders.paid).id;
    const retry = await carrierRow(other, 'RETRYABLE_CLEAN'); // closable by C-2: it does not block KEEP (K-4.1)
    const w1 = W();
    await report(t.s.orders.paid, w1);
    expect((await keep(t.s.orders.paid, r1.id, w1)).status).toBe(201);
    expect(await submit(other)).toEqual({ outcome: 'REFUSED', reason: 'ORDER_ALREADY_SUBMITTED' });
    expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [retry.id])).rows[0].status).toBe('FAILED_RETRYABLE');
    await expect(admin.query("UPDATE carrier_batch_results SET status = 'REQUESTING' WHERE id = $1", [retry.id])).rejects.toMatchObject({ message: expect.stringMatching(/^K-2:/) });
  });

  it('LWK-04 K-2: an adopted order carries ALREADY_SUBMITTED in every rebuilt version, so it is neither approvable nor in File B', async () => {
    const { s, r1, w1, orderId } = await s2();
    expect((await keep(orderId, r1.id, w1)).status).toBe(201);
    for (let i = 0; i < 2; i++) {
      const { view } = await pendingBatch(s.live);
      const it = view.items.find((x) => x.orderId === orderId)!;
      expect(it.exceptionCodes).toContain('ALREADY_SUBMITTED');
      expect(it.ineligibleReasons).toContain('ALREADY_SUBMITTED');
    }
  });

  it('LWK-05 K-4.1: KEEP is refused while another row is unsettled (UNKNOWN); the hold stays OPEN; the database refuses the same with the code check removed', async () => {
    const t = await twoBatches();
    const r1 = await carrierRow(t.s.paid.id, 'UNCERTAIN');
    await carrierRow(t.b2(t.s.orders.paid).id, 'UNKNOWN');
    const w1 = W();
    await report(t.s.orders.paid, w1);
    const r = await keep(t.s.orders.paid, r1.id, w1);
    expect([r.status, r.body.code]).toEqual([409, 'OTHER_ROW_UNSETTLED']);
    expect(await holdOf(t.s.orders.paid)).toMatchObject({ state: 'OPEN' });
    expect(await refusals(t.s.orders.paid)).toContain('OTHER_ROW_UNSETTLED');
    expect(await dbKeep({ orderId: t.s.orders.paid, sourceResultId: r1.id, waybill: w1, userId: resolver.id })).toMatch(/^K-4\.1:/);
    expect(await adoptions(t.s.orders.paid)).toBe(0);
  });

  it('LWK-05 (rule) K-4.1 with C-2: REQUESTING, UNKNOWN, MANUAL_* always block; FAILED_RETRYABLE blocks unless nothing can exist at the carrier', () => {
    const base = { id: 'r', waybill: null, carrierCode: 'GHN', uncertainAt: null, absenceVerifiedAt: null, lastSentAt: null, lastErrorCode: null };
    for (const status of ['REQUESTING', 'UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING']) expect(unsettled({ ...base, status }, [])).toBe(true);
    expect(unsettled({ ...base, status: 'FAILED_RETRYABLE' }, [])).toBe(false);
    const t0 = new Date('2026-12-21T00:00:00Z');
    const t1 = new Date('2026-12-21T00:05:00Z');
    expect(unsettled({ ...base, status: 'FAILED_RETRYABLE', uncertainAt: t0 }, [])).toBe(true);
    expect(unsettled({ ...base, status: 'FAILED_RETRYABLE', uncertainAt: t0, absenceVerifiedAt: t1, lastSentAt: t0 }, [])).toBe(false);
    expect(unsettled({ ...base, status: 'FAILED_RETRYABLE', uncertainAt: t0, absenceVerifiedAt: t0, lastSentAt: t1, lastErrorCode: 'X' }, [])).toBe(true);
    expect(nothingAtCarrier({ uncertainAt: t0, absenceVerifiedAt: t0, lastSentAt: t1, lastErrorCode: 'X' }, ['X'])).toEqual({ ok: true, basis: 'ABSENCE_VERIFIED_LATER_SEND_PRE_SEND' });
    expect(unsettled({ ...base, status: 'SUCCEEDED' }, [])).toBe(false);
  });

  it('LWK-06 K-4.2: a source row that never reached the carrier (validation failure, no uncertain send, no lookup finding W1) is refused, in the code and in the database', async () => {
    const t = await twoBatches();
    const r1 = await carrierRow(t.s.paid.id, 'NEVER_SENT');
    const w1 = W();
    await report(t.s.orders.paid, w1);
    const r = await keep(t.s.orders.paid, r1.id, w1);
    expect([r.status, r.body.code]).toEqual([409, 'SOURCE_NEVER_SENT']);
    expect(await dbKeep({ orderId: t.s.orders.paid, sourceResultId: r1.id, waybill: w1, userId: resolver.id })).toMatch(/^K-4\.2:/);
    // With a carrier lookup that finds W1 under the source row's client code, the same row is kept, graded CARRIER_LOOKUP (K-5).
    await atCarrier(r1.code, w1, '0');
    const ok = await keep(t.s.orders.paid, r1.id, w1);
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body).toMatchObject({ evidenceGrade: 'CARRIER_LOOKUP', evidenceVerified: true, codAcceptedSource: 'CARRIER_LOOKUP', codAcceptedVerified: true, absenceIncident: false });
  });

  it('LWK-07 K-4.3 / K-4.6: refusals for a waybill not reported in the case (WAYBILL_NOT_REPORTED) and one already on a shipment (WAYBILL_IN_USE); after the keep, no carrier row can take the adopted waybill', async () => {
    const { s, r1, w1, orderId } = await s2();
    const notReported = await keep(orderId, r1.id, W());
    expect([notReported.status, notReported.body.code]).toEqual([409, 'WAYBILL_NOT_REPORTED']);
    expect(await dbKeep({ orderId, sourceResultId: r1.id, waybill: W(), userId: resolver.id })).toMatch(/^K-4\.3:/);
    expect((await keep(orderId, r1.id, w1)).status).toBe(201);
    // The adopted waybill on a carrier row of another order (the deposit order of the same batch): refused by the database.
    const reuse = await admin
      .query(
        `INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, cod_accepted, waybill, source, is_simulated)
         SELECT ai.tenant_id, ai.id, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id, NULL, 'GHN', $2, 'SUCCEEDED', e.final_cod, e.final_cod, $3, 'MANUAL_IMPORT', true
           FROM approval_items ai JOIN order_export_items e ON e.id = ai.export_item_id WHERE ai.id = $1`,
        [s.deposit.id, `Z-${randomUUID().slice(0, 8)}`, w1],
      )
      .then(() => 'inserted', (e: Error) => e.message);
    expect(reuse).toMatch(/^K-2: an adopted waybill/);
    // A waybill already on a shipment is WAYBILL_IN_USE for another order's keep.
    const t2 = await twoBatches();
    const r2 = await carrierRow(t2.s.paid.id, 'UNCERTAIN');
    await report(t2.s.orders.paid, w1);
    const inUse = await keep(t2.s.orders.paid, r2.id, w1);
    expect([inUse.status, inUse.body.code]).toEqual([409, 'WAYBILL_IN_USE']);
  });

  it('LWK-08 K-4.4 / K-4.5: KEEP is refused while another SUCCEEDED row and its shipment are not attested cancelled, and when the other parcel was picked up; never an external cancellation event', async () => {
    const t = await twoBatches();
    const r1 = await carrierRow(t.s.paid.id, 'UNCERTAIN');
    // R2: the order sent again through batch 2, SUCCEEDED with W2 and its shipment.
    const r2 = await submit(t.b2(t.s.orders.paid).id);
    expect(r2).toMatchObject({ outcome: 'SUCCEEDED' });
    const { CreateShipment } = await import('../src/modules/shipping/application/tracking');
    const ship = await h.app.get(CreateShipment).execute(actor(), (r2 as { resultId: string }).resultId);
    const w2 = { carrierCode: 'GHN', waybill: ship!.waybill };
    const w1 = W();
    await report(t.s.orders.paid, w1);
    const notAttested = await keep(t.s.orders.paid, r1.id, w1);
    expect([notAttested.status, notAttested.body.code]).toEqual([409, 'OTHER_WAYBILL_NOT_ATTESTED']);
    expect(await dbKeep({ orderId: t.s.orders.paid, sourceResultId: r1.id, waybill: w1, userId: resolver.id })).toMatch(/^K-4\.4:/);
    // The other parcel picked up: refused even with the attestation.
    const sim = await h.http().post(`/shipping-accounts/${account.id}/simulator/tracking`).set(bearer(owner)).send({ waybill: w2.waybill, rawStatus: 'sim.picked_up', occurredAt: new Date(Date.UTC(2026, 11, 21, 2)).toISOString() });
    expect(sim.status).toBe(200);
    expect((await h.http().post(`/shipments/${ship!.id}/refresh`).set(bearer(owner))).body.status).toBe('PICKED_UP');
    const moving = await keep(t.s.orders.paid, r1.id, w1, { attestedCancelled: [w2] });
    expect([moving.status, moving.body.code]).toEqual([409, 'OTHER_PARCEL_MOVING']);
    expect(await dbKeep({ orderId: t.s.orders.paid, sourceResultId: r1.id, waybill: w1, userId: resolver.id, attested: [w2] })).toMatch(/^K-4\.5:/);
    expect(await holdOf(t.s.orders.paid)).toMatchObject({ state: 'OPEN' });
    expect(await count("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action LIKE 'shipping.external_cancellation%'", [world.a.id])).toBe(0);
  });

  it('LWK-08 (attested) K-4.4: with W2 attested cancelled and not picked up, KEEP succeeds; R2 stays SUCCEEDED and its shipment stays as evidence', async () => {
    const t = await twoBatches();
    const r1 = await carrierRow(t.s.paid.id, 'UNCERTAIN');
    const r2 = (await submit(t.b2(t.s.orders.paid).id)) as { resultId: string; outcome: string };
    const { CreateShipment } = await import('../src/modules/shipping/application/tracking');
    const ship = await h.app.get(CreateShipment).execute(actor(), r2.resultId);
    const w1 = W();
    await report(t.s.orders.paid, w1);
    const r = await keep(t.s.orders.paid, r1.id, w1, { attestedCancelled: [{ carrierCode: 'GHN', waybill: ship!.waybill }] });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    expect((await admin.query('SELECT status FROM carrier_batch_results WHERE id = $1', [r2.resultId])).rows[0].status).toBe('SUCCEEDED');
    expect(await count('SELECT count(*)::int AS n FROM shipments WHERE order_id = $1', [t.s.orders.paid])).toBe(2);
  });

  it('LWK-09 K-4.7: a second adoption for the same order is refused, by the code (ADOPTION_EXISTS) and by the unique key', async () => {
    const { r1, w1, orderId } = await s2();
    expect((await keep(orderId, r1.id, w1)).status).toBe(201);
    const w2 = W();
    await report(orderId, w2); // reopens the hold as case 2
    const again = await keep(orderId, r1.id, w2);
    expect([again.status, again.body.code]).toEqual([409, 'ADOPTION_EXISTS']);
    expect(await dbKeep({ orderId, sourceResultId: r1.id, waybill: w2, userId: resolver.id, attested: [{ carrierCode: 'GHN', waybill: w1 }] })).toMatch(/duplicate key/);
    expect(await adoptions(orderId)).toBe(1);
  });

  it('LWK-10 K-5: a lookup finding another waybill refuses KEEP (LATE_WAYBILL_MISMATCH)', async () => {
    const { r1, w1, orderId } = await s2();
    await atCarrier(r1.code, W(), '0');
    const r = await keep(orderId, r1.id, w1);
    expect([r.status, r.body.code]).toEqual([409, 'LATE_WAYBILL_MISMATCH']);
    expect(await holdOf(orderId)).toMatchObject({ state: 'OPEN' });
  });

  it('LWK-11 K-6 / S5: a live COD different from the snapshot is refused without the acknowledgement; with it, the N-2 check opens POST_SUBMISSION_FINANCIAL_CHANGE; a cod_accepted different from cod_sent opens CARRIER_COD_MISMATCH; payment rows are unchanged', async () => {
    const t = await twoBatches();
    const orderId = t.s.orders.deposit;
    const r1 = await carrierRow(t.s.deposit.id, 'UNCERTAIN');
    const codSent = (await admin.query<{ c: string }>('SELECT cod_sent::text AS c FROM carrier_batch_results WHERE id = $1', [r1.id])).rows[0]!.c;
    expect(codSent).toBe('300000');
    await t.s.pay(orderId, '300000', 'BALANCE'); // the customer paid the rest after R1's snapshot: the live COD is now 0
    const w1 = W();
    await report(orderId, w1);
    const payments = await count('SELECT count(*)::int AS n FROM payment_transactions WHERE order_id = $1', [orderId]);
    const refused = await keep(orderId, r1.id, w1, { codAccepted: '250000' });
    expect([refused.status, refused.body.code]).toEqual([409, 'COD_CHANGED_SINCE_SUBMISSION']);
    expect(refused.body.meta).toMatchObject({ codSent: '300000', liveFinalCod: '0' });
    const ok = await keep(orderId, r1.id, w1, { codAccepted: '250000', acknowledgeCodChange: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect(ok.body).toMatchObject({ codSent: '300000', codAccepted: '250000', codAcceptedSource: 'OPERATOR_EVIDENCE', codAcceptedVerified: false, exceptionCode: 'CARRIER_COD_MISMATCH', codChangeAcknowledged: true });
    const kinds = async () => (await admin.query<{ kind: string }>('SELECT kind FROM shipment_exceptions WHERE shipment_id = $1 ORDER BY kind', [ok.body.shipmentId])).rows.map((x) => x.kind);
    expect(await kinds()).toEqual(['CARRIER_COD_MISMATCH']);
    // The N-2 path: the consumer of order.late_waybill_kept runs the post-submission check.
    expect(await count("SELECT count(*)::int AS n FROM outbox_events WHERE tenant_id = $1 AND topic = 'order.late_waybill_kept' AND payload->>'orderId' = $2", [world.a.id, orderId])).toBe(1);
    await h.app.get(CheckPostSubmissionChange).execute(actor(), orderId);
    expect(await kinds()).toEqual(['CARRIER_COD_MISMATCH', 'POST_SUBMISSION_FINANCIAL_CHANGE']);
    expect(await count('SELECT count(*)::int AS n FROM payment_transactions WHERE order_id = $1', [orderId])).toBe(payments);
  });

  it('LWK-11 (rule) K-6: the acknowledgement is needed when the live COD differs, cannot be computed, or meets PAYMENT_REVIEW_REQUIRED (strings only)', () => {
    expect(codNeedsAcknowledgement('300000', { finalCod: '300000', paymentStatus: 'DEPOSIT_PAID' })).toBe(false);
    expect(codNeedsAcknowledgement('300000', { finalCod: '0', paymentStatus: 'PAID' })).toBe(true);
    expect(codNeedsAcknowledgement('300000', { finalCod: '300000', paymentStatus: 'PAYMENT_REVIEW_REQUIRED' })).toBe(true);
    expect(codNeedsAcknowledgement('300000', undefined)).toBe(true);
  });

  it('LWK-12 K-6: under PAYMENT_REVIEW_REQUIRED (an unverified payment), KEEP needs the acknowledgement and records the state; the database refuses an adoption without it', async () => {
    const t = await twoBatches();
    const orderId = t.s.orders.deposit;
    const r1 = await carrierRow(t.s.deposit.id, 'UNCERTAIN');
    const pending = await h.http().post(`/orders/${orderId}/payments`).set(bearer(staff)).set('Idempotency-Key', randomUUID()).send({ amount: '1000', method: 'BANK_TRANSFER', purpose: 'OTHER', occurredAt: new Date().toISOString() });
    expect(pending.status, JSON.stringify(pending.body)).toBeLessThan(300);
    const w1 = W();
    await report(orderId, w1);
    const refused = await keep(orderId, r1.id, w1);
    expect([refused.status, refused.body.code]).toEqual([409, 'COD_CHANGED_SINCE_SUBMISSION']);
    expect(refused.body.meta).toMatchObject({ paymentStatus: 'PAYMENT_REVIEW_REQUIRED' });
    // The database, without the code: an adoption whose live COD is unknown and that is not acknowledged violates the K-6 CHECK.
    expect(await dbKeep({ orderId, sourceResultId: r1.id, waybill: w1, userId: resolver.id, acknowledged: false })).toMatch(/violates check constraint "late_waybill_adoptions_check"/);
    const ok = await keep(orderId, r1.id, w1, { acknowledgeCodChange: true });
    expect(ok.status, JSON.stringify(ok.body)).toBe(201);
    expect((await admin.query('SELECT payment_review_required, cod_change_acknowledged FROM late_waybill_adoptions WHERE order_id = $1', [orderId])).rows).toEqual([{ payment_review_required: true, cod_change_acknowledged: true }]);
    await expect(admin.query('UPDATE late_waybill_adoptions SET cod_change_acknowledged = false WHERE order_id = $1', [orderId])).rejects.toMatchObject({ code: '42501', message: expect.stringMatching(/append-only table late_waybill_adoptions/) });
  });

  it('LWK-14 K-1 / K-3 database guards: append-only adoption (UPDATE, DELETE, TRUNCATE); one origin per shipment, origin and adoption never change; SoD on insert; no adoption without its KEEP event, its shipment and its resolved hold; no KEEP event without its adoption', async () => {
    const { r1, w1, orderId } = await s2();
    // SoD backstop: the reporter (owner) as resolver.
    expect(await dbKeep({ orderId, sourceResultId: r1.id, waybill: w1, userId: world.a.owner.id })).toMatch(/^K-3:/);
    // Deferred checks: no shipment, no hold resolution, an event of another decision.
    expect(await dbKeep({ orderId, sourceResultId: r1.id, waybill: w1, userId: resolver.id, skip: 'shipment' })).toMatch(/^K-1: an adoption commits only with its shipment/);
    expect(await dbKeep({ orderId, sourceResultId: r1.id, waybill: w1, userId: resolver.id, skip: 'hold' })).toMatch(/^K-2:/);
    expect(await dbKeep({ orderId, sourceResultId: r1.id, waybill: w1, userId: resolver.id, eventDecision: 'NO_DUPLICATE' })).toMatch(/^K-1: an adoption needs the RESOLVED event/);
    expect(await dbKeep({ orderId, sourceResultId: r1.id, waybill: w1, userId: resolver.id, skip: 'event' })).toMatch(/^K-1: an adoption needs the RESOLVED event/);
    // A KEEP event alone fails at commit.
    const hold = (await admin.query<{ id: string }>('SELECT id FROM order_holds WHERE order_id = $1', [orderId])).rows[0]!;
    const sha = createHash('sha256').update('x').digest('hex');
    const key = `t/${world.a.id}/order-holds/${hold.id}/1-${sha}.pdf`;
    await admin.query('INSERT INTO stored_files (tenant_id, storage_key, content, sha256, byte_size) VALUES ($1, $2, $3, $4, 1) ON CONFLICT DO NOTHING', [world.a.id, key, Buffer.from('x'), sha]);
    await expect(
      admin.query("INSERT INTO order_hold_events (tenant_id, hold_id, case_no, kind, actor_user_id, reason, detail, evidence_storage_key) VALUES ($1, $2, 1, 'RESOLVED', $3, 'x', $4::jsonb, $5)", [world.a.id, hold.id, resolver.id, JSON.stringify({ decision: KEEP }), key]),
    ).rejects.toMatchObject({ message: expect.stringMatching(/^K-1: a KEEP_LATE_WAYBILL resolution commits only with its adoption/) });
    // The real keep, then the adoption and the shipment are immutable.
    expect(await dbKeep({ orderId, sourceResultId: r1.id, waybill: w1, userId: resolver.id })).toBe('ok');
    const a = (await admin.query<{ id: string }>('SELECT id FROM late_waybill_adoptions WHERE order_id = $1', [orderId])).rows[0]!;
    await expect(admin.query("UPDATE late_waybill_adoptions SET reason = 'y' WHERE id = $1", [a.id])).rejects.toMatchObject({ code: '42501', message: expect.stringMatching(/UPDATE is not allowed on append-only table late_waybill_adoptions/) });
    await expect(admin.query('DELETE FROM late_waybill_adoptions WHERE id = $1', [a.id])).rejects.toMatchObject({ code: '42501', message: expect.stringMatching(/DELETE is not allowed on append-only table late_waybill_adoptions/) });
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await expect(c.query('TRUNCATE late_waybill_adoptions CASCADE')).rejects.toMatchObject({ message: expect.stringMatching(/not allowed on append-only table late_waybill_adoptions/) });
    } finally {
      await c.query('ROLLBACK');
      c.release();
    }
    await expect(admin.query("UPDATE shipments SET origin = 'CARRIER_RESULT', result_id = $2, adoption_id = NULL WHERE adoption_id = $1", [a.id, r1.id])).rejects.toMatchObject({ message: expect.stringMatching(/immutable/) });
    await expect(admin.query('UPDATE shipments SET adoption_id = NULL WHERE adoption_id = $1', [a.id])).rejects.toBeTruthy();
    // One origin: an adoption shipment with a result, or a carrier shipment without one, is refused by the CHECK.
    await expect(
      admin.query("INSERT INTO shipments (tenant_id, origin, version_id, export_item_id, order_id, shipping_account_id, carrier_code, waybill, cod_amount, is_simulated) SELECT tenant_id, 'CARRIER_RESULT', version_id, export_item_id, order_id, shipping_account_id, carrier_code, 'NOPE1', 0, true FROM late_waybill_adoptions WHERE id = $1", [a.id]),
    ).rejects.toMatchObject({ constraint: 'shipments_one_origin' });
  });

  it('LWK-15 K-3: the step-up (no challenge, wrong code, replay of a used challenge), the separation of duties (a resolver who reported the case), and another shop (404)', async () => {
    const { r1, w1, orderId } = await s2();
    const noChallenge = await post(resolverToken, orderId, { challengeId: randomUUID(), code: '000000', sourceResultId: r1.id, carrierCode: 'GHN', waybill: w1, reason: 'x', evidence: { contentType: 'application/pdf', base64: PDF } });
    expect([noChallenge.status, noChallenge.body.code]).toEqual([401, 'STEP_UP_REQUIRED']);
    const challengeId = await challenge(resolverToken, orderId);
    const wrong = await post(resolverToken, orderId, { challengeId, code: totp(resolver.totpSecret!, h.clock.now()) === '000000' ? '111111' : '000000', sourceResultId: r1.id, carrierCode: 'GHN', waybill: w1, reason: 'x', evidence: { contentType: 'application/pdf', base64: PDF } });
    expect(wrong.status).toBe(401);
    expect(await adoptions(orderId)).toBe(0);
    // Another shop's owner: 404 before anything else.
    const other = await post(ownerB, orderId, { challengeId, code: '000000', sourceResultId: r1.id, carrierCode: 'GHN', waybill: w1, reason: 'x', evidence: { contentType: 'application/pdf', base64: PDF } });
    expect(other.status).toBe(404);
    // A member without the resolver role: 403 (the permission).
    const noRole = await post(staff, orderId, { challengeId, code: '000000', sourceResultId: r1.id, carrierCode: 'GHN', waybill: w1, reason: 'x', evidence: { contentType: 'application/pdf', base64: PDF } });
    expect(noRole.status).toBe(403);
    // A second resolver who added evidence to the case may not keep it (H-3); the first one still may (SEPARATION_OF_DUTIES, not NO_ELIGIBLE).
    const r2 = await makeMember('keeper2', ['shop_manager']);
    await grant(r2.membershipId, 'carrier_reconciliation_resolver');
    const r2Token = (await login(h, r2, world.a.slug)).accessToken;
    await report(orderId, w1, r2Token);
    const sod = await keep(orderId, r1.id, w1, {}, r2, r2Token);
    expect([sod.status, sod.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
    expect(await refusals(orderId)).toContain('SEPARATION_OF_DUTIES');
    // The first resolver keeps it; a replay of the same request with a new key and the consumed challenge is refused.
    const cid = await challenge(resolverToken, orderId);
    const body = { challengeId: cid, code: totp(resolver.totpSecret!, h.clock.now()), sourceResultId: r1.id, carrierCode: 'GHN', waybill: w1, reason: 'giữ', evidence: { contentType: 'application/pdf', base64: PDF } };
    expect((await post(resolverToken, orderId, body)).status).toBe(201);
    expect((await post(resolverToken, orderId, body)).status).toBe(401);
    expect(await adoptions(orderId)).toBe(1);
  });

  it('LWK-19 K-5 / K-8: the evidence file follows H-6 (type and size checked); the route needs the dedicated role that no member holds by default, like the two hold routes', async () => {
    const { r1, w1, orderId } = await s2();
    const cid = await challenge(resolverToken, orderId);
    const badType = await post(resolverToken, orderId, { challengeId: cid, code: '000000', sourceResultId: r1.id, carrierCode: 'GHN', waybill: w1, reason: 'x', evidence: { contentType: 'image/png', base64: PDF } });
    expect([badType.status, badType.body.code]).toEqual([400, 'EVIDENCE_TYPE_MISMATCH']);
    // The owner holds every ordinary permission but not the dedicated resolver role: refused like ResolveHold.
    const ownerTry = await post(owner, orderId, { challengeId: cid, code: '000000', sourceResultId: r1.id, carrierCode: 'GHN', waybill: w1, reason: 'x', evidence: { contentType: 'application/pdf', base64: PDF } });
    const ownerHold = await h.http().post(`/orders/${orderId}/hold-resolution`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ challengeId: cid, code: '000000', decision: 'NO_DUPLICATE', reason: 'x', evidence: { contentType: 'application/pdf', base64: PDF } });
    expect(ownerTry.status).toBe(403);
    expect(ownerHold.status).toBe(403);
  });
});
