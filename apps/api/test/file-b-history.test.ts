import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { ApprovalRepository } from '../src/modules/exports/application/approval-ports';
import { OpenApprovalRequest } from '../src/modules/exports/application/approvals';
import { GenerateExportFiles } from '../src/modules/exports/application/files';
import { R13Switch } from '../src/modules/exports/application/r13-switch';
import { MarkStaleVersions } from '../src/modules/exports/application/versions';
import type { ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { totp } from '../src/shared/infrastructure/security/totp';
import { pendingScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { holdNext, lockProbe } from './support/locks';
import { addShopMember, createWorld, type TestUser, type World } from './support/world';

/**
 * Step 13.F (ADR-016 §3.4 O-13, O-34, O-41, O-43 … O-45): who may start a File B, judged by the whole history of the batch and
 * through the route, not only by the database function. The R-13 switch is turned on for this file only.
 * ONE-31, 33, 35, 36, 39, 40, 41, 43, 44, 45, 46, 47, 48.
 */
describe('the history of a batch and the start of its File B (13.F)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let socialId: string;
  let account: ShippingAccountRow;
  /** Managers with the File B role: they may decide, generate versions, and start. */
  let manager: TestUser;
  let managerToken: string;
  /** A submitter who never decides anything, so that somebody else can always start. */
  let other: TestUser;

  const grant = async (membershipId: string, role: string) => {
    const g = await h.http().post(`/members/${membershipId}/dedicated-roles/grant`).set(bearer(owner)).send({ role, reason: 'phân công' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
  };
  const revoke = async (membershipId: string, role: string) => {
    const r = await h.http().post(`/members/${membershipId}/dedicated-roles/revoke`).set(bearer(owner)).send({ role, reason: 'đổi người' });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
  };
  const submitter = async (name: string, ...base: string[]) => {
    const user = await addShopMember(admin, world.a.id, name, base);
    await grant(user.membershipId, 'carrier_file_submitter');
    return { user, token: (await login(h, user, world.a.slug)).accessToken };
  };

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'fbh');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;
    account = (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(owner))
        .send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
    ({ user: manager, token: managerToken } = await submitter('manager', 'shop_manager'));
    ({ user: other } = await submitter('other', 'order_staff'));
    h.app.get(R13Switch).on = true;
  });
  afterAll(async () => {
    if (h) h.app.get(R13Switch).on = false;
    await h?.close();
    await admin?.end();
  });

  const pending = () => pendingScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });
  const system = () => ({ tenantId: world.a.id, userId: null });
  const ready = async (versionId: string) => {
    await h.app.get(GenerateExportFiles).execute(system(), versionId);
    await h.app.get(OpenApprovalRequest).execute(system(), versionId);
    return versionId;
  };
  /** The next version of the batch, made by a person, with its files and its open request. */
  const regenerate = async (batchId: string, token: string) => {
    const r = await h.http().post(`/export-batches/${batchId}/regenerate`).set(bearer(token));
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return ready((r.body as { id: string }).id);
  };
  const hashOf = async (versionId: string) => ((await h.http().get(`/export-versions/${versionId}`).set(bearer(owner))).body as { contentHash: string }).contentHash;
  const decideNow = async (token: string, versionId: string, body: Record<string, unknown>) =>
    h
      .http()
      .post(`/export-versions/${versionId}/approval-decisions`)
      .set(bearer(token))
      .set('Idempotency-Key', randomUUID())
      .send({ contentHashSeen: await hashOf(versionId), ...body });
  const decide = async (token: string, versionId: string, body: Record<string, unknown> = { decision: 'APPROVE_ALL' }) => {
    const r = await decideNow(token, versionId, body);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return r.body as { decision: { id: string }; items: { id: string; orderId: string; outcome: string; exportItemId: string }[] };
  };
  const reject = { decision: 'REJECT_VERSION', reason: 'sai giá' };
  const start = async (user: TestUser, token: string, versionId: string) => {
    h.clock.advance(16 * 60_000);
    const c = await h.http().post('/step-up/challenges').set(bearer(token)).send({ action: 'file_b_start', targetType: 'export_version', targetId: versionId });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    return h
      .http()
      .post(`/export-versions/${versionId}/file-b-start`)
      .set(bearer(token))
      .set('Idempotency-Key', randomUUID())
      .send({ challengeId: c.body.challengeId, code: totp(user.totpSecret!, h.clock.now()), shippingAccountId: account.id })
      .then((r) => r); // sent now
  };
  const nothingWritten = async (versionId: string) => {
    expect((await admin.query('SELECT status, submission_channel FROM order_export_versions WHERE id = $1', [versionId])).rows).toEqual([{ status: 'PARTIALLY_APPROVED', submission_channel: null }]);
    expect((await admin.query('SELECT 1 FROM carrier_batch_results WHERE version_id = $1', [versionId])).rowCount).toBe(0);
  };
  const lastRefusal = async (versionId: string) =>
    (await admin.query<{ data: Record<string, unknown> }>("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'carrier.file_b_start_refused' AND entity_id = $2 ORDER BY seq DESC LIMIT 1", [world.a.id, versionId])).rows[0]?.data;
  /** The manager is refused for `rule` while somebody else could start, and nothing is written. */
  const refusedFor = async (versionId: string, rule: 'O-41' | 'O-45') => {
    const r = await start(manager, managerToken, versionId);
    expect([r.status, r.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
    expect(await lastRefusal(versionId)).toMatchObject({ reason: 'SEPARATION_OF_DUTIES', rule });
    await nothingWritten(versionId);
  };
  const generatedBy = async (versionId: string) => (await admin.query<{ g: string | null }>('SELECT generated_by AS g FROM order_export_versions WHERE id = $1', [versionId])).rows[0]!.g;

  it('ONE-35 the person who made the version may not start it, although somebody else approved it', async () => {
    const s = await pending();
    const v2 = await regenerate(s.batchId, managerToken);
    expect(await generatedBy(v2)).toBe(manager.id);
    await decide(owner, v2);
    await refusedFor(v2, 'O-41');
    // The maker of an OLDER version is no creator of this one and decided on nothing (O-43, O-44).
    const v3 = await regenerate(s.batchId, staff);
    await decide(owner, v3);
    expect((await start(manager, managerToken, v3)).status).toBe(201);
  });

  const waiver = async (sodWaiver: boolean) => {
    const p = await h.http().post('/policies/approval/versions').set(bearer(owner)).send({ value: { sodWaiver }, reason: 'shop một người' });
    expect(p.status, JSON.stringify(p.body)).toBe(201);
    expect((await h.http().post(`/policy-versions/${(p.body as { id: string }).id}/approve`).set(bearer(owner))).status).toBe(200);
  };

  it('ONE-36 the waiver that lets a small shop approve its own version does not let the same person start the File B', async () => {
    const s = await pending();
    const v2 = await regenerate(s.batchId, managerToken);
    expect((await decideNow(managerToken, v2, { decision: 'APPROVE_ALL' })).body.code).toBe('SOD_VIOLATION'); // without the waiver not even the approval
    await waiver(true);
    try {
      await decide(managerToken, v2);
      await refusedFor(v2, 'O-41');
    } finally {
      await waiver(false);
    }
  });

  it('ONE-39 a version that the system made has no creator: whoever ran the consolidation by hand may start it', async () => {
    const s = await pending();
    // Somebody of the staff who also runs the livestreams does the consolidation by hand; the batch and its version come from the consumer, as in the worker.
    const { user: second, token: secondToken } = await submitter('host', 'order_staff', 'live_host_assistant');
    const run = await h.http().post(`/livestreams/${s.live}/consolidate`).set(bearer(secondToken));
    expect(run.status, JSON.stringify(run.body)).toBeLessThan(300);
    const { CreateBatchForRun } = await import('../src/modules/exports/application/versions');
    const { batch } = await h.app.get(CreateBatchForRun).execute(system(), { runId: (run.body as { id: string }).id, livestreamId: s.live });
    const v = await ready(batch.currentVersionId!);
    expect(await generatedBy(v)).toBeNull();
    await decide(owner, v);
    expect((await start(second, secondToken, v)).status).toBe(201);
    expect(await generatedBy(v)).toBeNull();
    await revoke(second.membershipId, 'carrier_file_submitter');
  });

  it('ONE-40 who approved an earlier version is refused for the current one, also after that decision was invalidated by a change of an order', async () => {
    const s = await pending();
    const first = await decide(managerToken, s.versionId);
    await s.pay(s.orders.deposit, '100000', 'DEPOSIT');
    await h.app.get(MarkStaleVersions).execute(system(), { orderId: s.orders.deposit }, 'payment verified');
    expect((await admin.query('SELECT 1 FROM approval_invalidations WHERE decision_id = $1', [first.decision.id])).rowCount).toBe(1);
    const v2 = (await admin.query<{ v: string }>('SELECT current_version_id AS v FROM order_export_batches WHERE id = $1', [s.batchId])).rows[0]!.v;
    const current = v2 === s.versionId ? await regenerate(s.batchId, staff) : await ready(v2);
    await decide(owner, current);
    // The version itself could be started: it is current and approved, and the refusal names the decider rule.
    await refusedFor(current, 'O-45');
  });

  it('ONE-41 who rejected an earlier version is refused too: the whole version, or single orders of it', async () => {
    const whole = await pending();
    await decide(managerToken, whole.versionId, reject);
    const a = await regenerate(whole.batchId, staff);
    await decide(owner, a);
    await refusedFor(a, 'O-45');

    const part = await pending();
    const items = (await admin.query<{ id: string; order_id: string }>('SELECT id, order_id FROM order_export_items WHERE version_id = $1', [part.versionId])).rows;
    const itemOf = (orderId: string) => items.find((i) => i.order_id === orderId)!.id;
    const d = await decide(managerToken, part.versionId, { decision: 'APPROVE_SELECTED', approveItemIds: [itemOf(part.orders.paid)], rejectItems: [{ itemId: itemOf(part.orders.deposit), reason: 'chờ khách' }] });
    expect(d.items.find((i) => i.orderId === part.orders.deposit)!.outcome).toBe('REJECTED');
    const b = await regenerate(part.batchId, staff);
    await decide(owner, b);
    await refusedFor(b, 'O-45');
  });

  it('ONE-43 reading is no decision: who listed, opened and downloaded every version, and was refused a decision, may start', async () => {
    const s = await pending();
    await decide(owner, s.versionId);
    const v2 = await regenerate(s.batchId, staff);
    for (const path of [`/livestreams/${s.live}/export-batches`, '/export-batches', `/export-batches/${s.batchId}`]) expect((await h.http().get(path).set(bearer(managerToken))).status, path).toBe(200);
    for (const v of [s.versionId, v2]) {
      for (const path of [`/export-versions/${v}`, `/export-versions/${v}/freshness`, `/export-versions/${v}/approval`]) expect((await h.http().get(path).set(bearer(managerToken))).status, path).toBe(200);
      const files = (await h.http().get(`/export-versions/${v}/files`).set(bearer(managerToken))).body.items as { id: string }[];
      expect(files.length).toBeGreaterThan(0);
      for (const f of files) expect((await h.http().get(`/export-files/${f.id}/download`).set(bearer(managerToken)).buffer(true)).status).toBe(200);
    }
    const refused = await h.http().post(`/export-versions/${v2}/approval-decisions`).set(bearer(managerToken)).set('Idempotency-Key', randomUUID()).send({ decision: 'APPROVE_ALL', contentHashSeen: 'f'.repeat(64) });
    expect([refused.status, refused.body.code]).toEqual([409, 'STALE_VERSION']);
    await decide(owner, v2);
    expect((await start(manager, managerToken, v2)).status).toBe(201);
  });

  it('ONE-44 a decision on a new version leaves the earlier decision and its items as they were; the application may not change or delete any of them', async () => {
    const s = await pending();
    const first = await decide(managerToken, s.versionId);
    const snapshot = async () => ({
      decision: (await admin.query('SELECT to_jsonb(d) AS d FROM approval_decisions d WHERE id = $1', [first.decision.id])).rows,
      items: (await admin.query('SELECT to_jsonb(i) AS i FROM approval_items i WHERE decision_id = $1 ORDER BY id', [first.decision.id])).rows,
    });
    const before = await snapshot();
    expect(before.items).toHaveLength(3);
    const v2 = await regenerate(s.batchId, staff);
    await decide(owner, v2);
    expect(await snapshot()).toEqual(before);
    expect((await admin.query('SELECT approved_by FROM approval_decisions WHERE export_batch_id = $1 ORDER BY version_no', [s.batchId])).rows).toEqual([{ approved_by: manager.id }, { approved_by: world.a.owner.id }]);
    for (const table of ['approval_decisions', 'approval_items', 'approval_invalidations'])
      expect((await admin.query("SELECT has_table_privilege('lsc_app', $1, 'DELETE') AS d, has_table_privilege('lsc_app', $1, 'TRUNCATE') AS t, has_any_column_privilege('lsc_app', $1, 'UPDATE') AS u", [table])).rows, table).toEqual([{ d: false, t: false, u: false }]);
  });

  it('ONE-45 the whole batch is read: a rejection of the first version still refuses its decider after four more versions', async () => {
    const s = await pending();
    await decide(managerToken, s.versionId, reject);
    let last = s.versionId;
    for (let i = 0; i < 4; i++) last = await regenerate(s.batchId, staff);
    expect((await admin.query('SELECT max(version_no)::int AS n FROM order_export_versions WHERE batch_id = $1', [s.batchId])).rows[0].n).toBe(5);
    await decide(owner, last);
    await refusedFor(last, 'O-45');
  });

  it('ONE-46 when everybody who holds the File B role has decided on some version of the batch, nobody can start: NO_ELIGIBLE_SUBMITTER, also with the waiver of a small shop', async () => {
    const { user: second, token: secondToken } = await submitter('manager2', 'shop_manager');
    await revoke(other.membershipId, 'carrier_file_submitter');
    try {
      const s = await pending();
      await decide(managerToken, s.versionId, reject);
      const v2 = await regenerate(s.batchId, staff);
      await decide(secondToken, v2, reject);
      const v3 = await regenerate(s.batchId, staff);
      await decide(owner, v3);
      await waiver(true);
      for (const [user, token] of [[manager, managerToken], [second, secondToken]] as const) {
        const r = await start(user, token, v3);
        expect([r.status, r.body.code]).toEqual([409, 'NO_ELIGIBLE_SUBMITTER']);
      }
      await nothingWritten(v3);
    } finally {
      await waiver(false);
      await revoke(second.membershipId, 'carrier_file_submitter');
      await grant(other.membershipId, 'carrier_file_submitter');
    }
  });

  it('ONE-47 only this batch counts: a decision on another batch of the shop refuses nobody', async () => {
    const elsewhere = await pending();
    await decide(managerToken, elsewhere.versionId);
    const s = await pending();
    await decide(owner, s.versionId);
    expect((await start(manager, managerToken, s.versionId)).status).toBe(201);
    await refusedFor(elsewhere.versionId, 'O-45');
  });

  it('ONE-48 the decision first: a start by the same person waits for the lock of the batch, then sees the decision and is refused', async () => {
    const s = await pending();
    const held = holdNext(h.app.get(ApprovalRepository), 'insertDecision'); // the batch is locked, the decision written, nothing committed
    const deciding = decideNow(managerToken, s.versionId, { decision: 'APPROVE_ALL' }).then((r) => r);
    const pid = await held.pid;
    const starting = start(manager, managerToken, s.versionId);
    await lockProbe(admin).waitsFor(pid);
    held.release();
    const [decided, started] = await Promise.all([deciding, starting]);
    expect(decided.status, JSON.stringify(decided.body)).toBe(201);
    expect([started.status, started.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
    await nothingWritten(s.versionId);
  });

  it('ONE-33 a holder of the File B role without two-factor login reaches neither the challenge nor the start', async () => {
    const s = await pending();
    await decide(owner, s.versionId);
    const user = await addShopMember(admin, world.a.id, 'no-totp', ['order_staff']);
    const token = (await login(h, user, world.a.slug)).accessToken; // before the grant, so nothing asks for the second factor
    await grant(user.membershipId, 'carrier_file_submitter');
    const challenge = await h.http().post('/step-up/challenges').set(bearer(token)).send({ action: 'file_b_start', targetType: 'export_version', targetId: s.versionId });
    const started = await h
      .http()
      .post(`/export-versions/${s.versionId}/file-b-start`)
      .set(bearer(token))
      .set('Idempotency-Key', randomUUID())
      .send({ challengeId: randomUUID(), code: '000000', shippingAccountId: account.id });
    expect([challenge.status, challenge.body.code, started.status, started.body.code]).toEqual([403, 'MFA_ENROLLMENT_REQUIRED', 403, 'MFA_ENROLLMENT_REQUIRED']);
    await nothingWritten(s.versionId);
    await revoke(user.membershipId, 'carrier_file_submitter');
  });

  it('ONE-31 who started a File B, gave the role back and got the resolver role is still refused for the rows of that start', async () => {
    const { user, token } = await submitter('switcher', 'shop_manager');
    const s = await pending();
    await decide(owner, s.versionId);
    expect((await start(user, token, s.versionId)).status).toBe(201);
    await revoke(user.membershipId, 'carrier_file_submitter');
    await grant(user.membershipId, 'carrier_outcome_resolver');
    const independent = await addShopMember(admin, world.a.id, 'resolver', ['shop_manager']);
    await grant(independent.membershipId, 'carrier_outcome_resolver');
    await login(h, independent, world.a.slug); // only a holder with two-factor login counts as somebody else who could decide
    const row = (await admin.query<{ id: string; created_by: string }>('SELECT id, created_by FROM carrier_batch_results WHERE version_id = $1 ORDER BY id LIMIT 1', [s.versionId])).rows[0]!;
    expect(row.created_by).toBe(user.id);
    const request = await h.http().post(`/carrier-results/${row.id}/reconciliation-requests`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ reason: 'không có trong file kết quả' });
    expect(request.status, JSON.stringify(request.body)).toBe(201);
    const requestId = (await admin.query<{ id: string }>("SELECT id FROM carrier_reconciliation_requests WHERE result_id = $1 AND status = 'OPEN'", [row.id])).rows[0]!.id;
    h.clock.advance(16 * 60_000);
    const c = await h.http().post('/step-up/challenges').set(bearer(token)).send({ action: 'carrier_outcome_resolve', targetType: 'carrier_result', targetId: row.id });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const r = await h
      .http()
      .post(`/carrier-results/${row.id}/resolution`)
      .set(bearer(token))
      .set('Idempotency-Key', randomUUID())
      .send({
        requestId,
        challengeId: c.body.challengeId,
        code: totp(user.totpSecret!, h.clock.now()),
        outcome: 'FOUND',
        waybill: `GHN${randomBytes(5).toString('hex').toUpperCase()}`,
        codAccepted: '0',
        reason: 'thấy trên cổng hãng',
        evidence: { contentType: 'application/pdf', base64: Buffer.from('%PDF-1.4\n%%EOF\n').toString('base64') },
      });
    expect([r.status, r.body.code]).toEqual([403, 'SEPARATION_OF_DUTIES']);
    expect((await admin.query('SELECT status, resolution_id FROM carrier_batch_results WHERE id = $1', [row.id])).rows).toEqual([{ status: 'MANUAL_SUBMITTING', resolution_id: null }]);
  });
});
