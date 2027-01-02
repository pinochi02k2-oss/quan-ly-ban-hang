import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { GrantMemberRole } from '../src/modules/identity/application/use-cases/dedicated-roles';
import { DEDICATED_ROLES } from '../src/modules/identity/domain/dedicated-roles';
import { z } from 'zod';
import { TransactionRunner } from '../src/shared/application/transaction';
import type { AuthContext } from '../src/shared/domain/auth-context';
import { queryMany } from '../src/shared/infrastructure/db/sql';
import { FROM_REQUEST } from './support/audit-trace';
import { sampleOverlap } from './support/concurrency';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { addShopMember, createWorld, type TestUser, type World } from './support/world';

/**
 * Phase 11 step 11.B.2 (ADR-016 §3.6 O-20 and the amendment of 2026-12-07; migration 0042): the three dedicated
 * carrier roles, given and taken one at a time by a shop owner, and given up by their holder.
 * ROL-01 … ROL-19, ROL-21 … ROL-27, ROL-29, ROL-35. The migration side of ROL-01 is in migration-0042.test.ts.
 */
const FILE = 'carrier_file_submitter';
const HOLD = 'carrier_reconciliation_resolver';
const OUTCOME = 'carrier_outcome_resolver';
const DEDICATED_PERMISSIONS = ['batches.submit_file_b', 'carrier.reconciliation.resolve', 'shipments.reconciliation.read_evidence', 'shipments.reconciliation.resolve'];

describe('dedicated carrier roles (11.B.2: ROL-01..19, 21..27, 29, 35)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  const tokens: Record<string, string> = {};
  const people: Record<string, TestUser> = {};

  const member = (name: string, roleCodes: string[]) => addShopMember(admin, world.a.id, name, roleCodes);

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'ded');
    h = await createHarness();
    people.owner = world.a.owner;
    people.staff = world.a.staff; // order_staff
    people.admin = world.a.admin; // shop_admin
    people.manager = await member('manager', ['shop_manager']);
    people.manager2 = await member('manager2', ['shop_manager']);
    people.staff2 = await member('staff2', ['order_staff']);
    people.cs = await member('cs', ['customer_service']);
    people.owner2 = await member('owner2', ['shop_owner']);
    for (const [k, u] of Object.entries(people)) tokens[k] = (await login(h, u, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const grant = (token: string, membershipId: string, role: string, reason: string | undefined = 'phân công nhiệm vụ') =>
    h.http().post(`/members/${membershipId}/dedicated-roles/grant`).set(bearer(token)).send({ role, reason });
  const revoke = (token: string, membershipId: string, role: string, reason = 'đổi nhiệm vụ') => h.http().post(`/members/${membershipId}/dedicated-roles/revoke`).set(bearer(token)).send({ role, reason });
  const selfRevoke = (token: string, role: string, reason = 'không còn phụ trách', extra: Record<string, unknown> = {}) =>
    h.http().post('/me/dedicated-roles/revoke').set(bearer(token)).send({ role, reason, ...extra });
  const setRoles = (token: string, membershipId: string, roles: string[], reason?: string) =>
    h.http().put(`/members/${membershipId}/roles`).set(bearer(token)).send(reason === undefined ? { roles } : { roles, reason });
  const rows = async (membershipId: string) =>
    (
      await admin.query<{ code: string; granted_at: Date; granted_by: string | null; exclusive_group: string | null }>(
        'SELECT r.code, mr.granted_at, mr.granted_by, mr.exclusive_group FROM tenant_member_roles mr JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id WHERE mr.membership_id = $1 ORDER BY r.code',
        [membershipId],
      )
    ).rows;
  const codes = async (membershipId: string) => (await rows(membershipId)).map((r) => r.code);
  /** Clears every dedicated role of the member directly (revocation is not guarded in the database). */
  const clear = (membershipId: string) =>
    admin.query("DELETE FROM tenant_member_roles mr USING roles r WHERE mr.membership_id = $1 AND r.tenant_id = mr.tenant_id AND r.id = mr.role_id AND r.code = ANY($2)", [
      membershipId,
      [FILE, HOLD, OUTCOME],
    ]);
  const audits = async (action: string, membershipId: string) =>
    (
      await admin.query<{ actor_user_id: string | null; data: Record<string, unknown> }>('SELECT actor_user_id, data FROM audit_logs WHERE tenant_id = $1 AND action = $2 AND entity_id = $3 ORDER BY seq', [
        world.a.id,
        action,
        membershipId,
      ])
    ).rows;
  /** Runs `sql` as a direct statement of the acting user `userId` (app.user_id), to reach the database backstop. */
  const asUser = async (userId: string, sql: string, params: unknown[]) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [world.a.id, userId]);
      await c.query(sql, params);
      await c.query('COMMIT');
    } catch (e) {
      await c.query('ROLLBACK');
      throw e;
    } finally {
      c.release();
    }
  };
  const directGrant = (actorUserId: string, membershipId: string, role: string, grantedBy = actorUserId) =>
    asUser(actorUserId, 'INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id, granted_by) SELECT $1, $2, r.id, $4 FROM roles r WHERE r.tenant_id = $1 AND r.code = $3', [
      world.a.id,
      membershipId,
      role,
      grantedBy,
    ]);

  it('ROL-01 / ROL-07 every tenant has the three roles, each with exactly its own permissions and no member; shop_owner and shop_manager templates hold none of the four', async () => {
    for (const tenantId of [world.a.id, world.b.id]) {
      const roles = (
        await admin.query<{ code: string; is_system: boolean; perms: string[]; members: number }>(
          `SELECT r.code, r.is_system, array_agg(rp.permission_code ORDER BY rp.permission_code) AS perms,
                  (SELECT count(*)::int FROM tenant_member_roles mr WHERE mr.tenant_id = r.tenant_id AND mr.role_id = r.id) AS members
             FROM roles r JOIN role_permissions rp ON rp.tenant_id = r.tenant_id AND rp.role_id = r.id
            WHERE r.tenant_id = $1 AND r.code = ANY($2) GROUP BY r.tenant_id, r.id, r.code, r.is_system ORDER BY r.code`,
          [tenantId, [FILE, HOLD, OUTCOME]],
        )
      ).rows;
      expect(roles).toEqual([
        { code: FILE, is_system: true, perms: ['batches.submit_file_b'], members: 0 },
        { code: OUTCOME, is_system: true, perms: ['carrier.reconciliation.resolve'], members: 0 },
        { code: HOLD, is_system: true, perms: ['shipments.reconciliation.read_evidence', 'shipments.reconciliation.resolve'], members: 0 },
      ]);
      // No other role of the tenant holds any of the four permissions.
      const elsewhere = await admin.query('SELECT 1 FROM role_permissions rp JOIN roles r ON r.tenant_id = rp.tenant_id AND r.id = rp.role_id WHERE rp.tenant_id = $1 AND rp.permission_code = ANY($2) AND r.code <> ALL($3)', [
        tenantId,
        DEDICATED_PERMISSIONS,
        [FILE, HOLD, OUTCOME],
      ]);
      expect(elsewhere.rowCount).toBe(0);
    }
    const templates = await admin.query("SELECT 1 FROM system_role_template_permissions WHERE role_code IN ('shop_owner', 'shop_manager') AND permission_code = ANY($1)", [DEDICATED_PERMISSIONS]);
    expect(templates.rowCount).toBe(0);
    expect((await admin.query("SELECT bool_and(is_privileged) AS p FROM permissions WHERE code = ANY($1)", [DEDICATED_PERMISSIONS])).rows[0].p).toBe(true);
  });

  it('the application copy of the dedicated roles equals the database catalog', async () => {
    const db = (
      await admin.query<{ role_code: string; exclusive_group: string; eligible_roles: string[]; grantor_role: string; perms: string[] }>(
        `SELECT d.role_code, d.exclusive_group, d.eligible_roles, d.grantor_role, array_agg(p.permission_code ORDER BY p.permission_code) AS perms
           FROM dedicated_roles d JOIN dedicated_role_permissions p ON p.role_code = d.role_code GROUP BY d.role_code ORDER BY d.role_code`,
      )
    ).rows.map((r) => ({ code: r.role_code, permissions: r.perms, exclusiveGroup: r.exclusive_group, eligibleRoles: [...r.eligible_roles].sort(), grantorRole: r.grantor_role }));
    const app = [...DEDICATED_ROLES]
      .map((r) => ({ code: r.code, permissions: [...r.permissions].sort(), exclusiveGroup: r.exclusiveGroup, eligibleRoles: [...r.eligibleRoles].sort(), grantorRole: r.grantorRole }))
      .sort((x, y) => x.code.localeCompare(y.code));
    expect(app).toEqual(db);
  });

  it('ROL-02 / ROL-11 / ROL-16 a grant adds one role, keeps every other role and its granted_at/granted_by, is idempotent and audited, and touches nobody else', async () => {
    const before = await rows(people.staff!.membershipId);
    const others = { staff2: await rows(people.staff2!.membershipId), manager: await rows(people.manager!.membershipId) };
    const r = await grant(tokens.owner!, people.staff!.membershipId, FILE, 'phụ trách File B');
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body.changed).toBe(true);
    const after = await rows(people.staff!.membershipId);
    expect(after.filter((x) => x.code !== FILE)).toEqual(before);
    expect(after.find((x) => x.code === FILE)).toMatchObject({ granted_by: world.a.owner.id, exclusive_group: 'carrier_duty' });
    expect(after.map((x) => x.code)).toEqual(['carrier_file_submitter', 'order_staff']); // nothing else, no resolver role (ROL-11)
    const again = await grant(tokens.owner!, people.staff!.membershipId, FILE, 'lần nữa');
    expect([again.status, again.body.changed]).toEqual([200, false]);
    expect(await audits('membership.role_granted', people.staff!.membershipId)).toHaveLength(1);
    expect({ staff2: await rows(people.staff2!.membershipId), manager: await rows(people.manager!.membershipId) }).toEqual(others); // ROL-16
    await clear(people.staff!.membershipId);
  });

  it('ROL-03 a revocation removes only that role and is idempotent; the owner role cannot be reached through it', async () => {
    expect((await grant(tokens.owner!, people.manager!.membershipId, OUTCOME)).status).toBe(200);
    const r = await revoke(tokens.owner!, people.manager!.membershipId, OUTCOME);
    expect([r.status, r.body.changed]).toEqual([200, true]);
    expect(await codes(people.manager!.membershipId)).toEqual(['shop_manager']);
    expect((await revoke(tokens.owner!, people.manager!.membershipId, OUTCOME)).body.changed).toBe(false);
    const owner = await revoke(tokens.owner2!, world.a.owner.membershipId, 'shop_owner');
    expect([owner.status, owner.body.code]).toEqual([400, 'NOT_A_DEDICATED_ROLE']);
    expect(await codes(world.a.owner.membershipId)).toContain('shop_owner');
  });

  it('ROL-04 / ROL-23 / ROL-35 SetMemberRoles needs a reason, refuses any dedicated role, keeps the dedicated rows untouched, and audits the reason', async () => {
    expect((await grant(tokens.owner!, people.staff2!.membershipId, FILE)).status).toBe(200);
    const kept = (await rows(people.staff2!.membershipId)).find((x) => x.code === FILE);
    const noReason = await setRoles(tokens.owner!, people.staff2!.membershipId, ['order_staff', 'auditor']);
    expect(noReason.status).toBe(400);
    for (const role of [FILE, HOLD, OUTCOME]) {
      const add = await setRoles(tokens.owner!, people.staff2!.membershipId, ['order_staff', role], 'thử thêm');
      expect([add.status, add.body.code], role).toEqual([400, 'DEDICATED_ROLE_NOT_SETTABLE']);
    }
    const ok = await setRoles(tokens.owner!, people.staff2!.membershipId, ['order_staff', 'auditor'], 'thêm quyền xem');
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect((await rows(people.staff2!.membershipId)).find((x) => x.code === FILE)).toEqual(kept); // untouched, whatever the list
    const emptied = await setRoles(tokens.owner!, people.staff2!.membershipId, ['auditor'], 'bỏ order_staff');
    expect(emptied.status).toBe(200);
    expect(await codes(people.staff2!.membershipId)).toEqual(['auditor', FILE]);
    const last = (await audits('membership.roles_changed', people.staff2!.membershipId)).at(-1)!;
    expect(last).toMatchObject({ actor_user_id: world.a.owner.id, data: { before: ['auditor', FILE, 'order_staff'], after: ['auditor', FILE], reason: 'bỏ order_staff' } });
    // The kept dedicated role is no longer backed by an eligible role: the audit says so (re-checked at action time).
    expect(last!.data.dedicatedWithoutEligibility).toEqual([FILE]);
    await clear(people.staff2!.membershipId);
    await setRoles(tokens.owner!, people.staff2!.membershipId, ['order_staff'], 'trả lại');
  });

  it('ROL-05 a grant and a concurrent SetMemberRoles on the same member: no role is lost', async () => {
    const [g, s] = await Promise.all([grant(tokens.owner!, people.staff2!.membershipId, FILE), setRoles(tokens.owner!, people.staff2!.membershipId, ['order_staff', 'auditor'], 'thêm kiểm toán')]);
    expect([g.status, s.status]).toEqual([200, 200]);
    expect(await codes(people.staff2!.membershipId)).toEqual(['auditor', FILE, 'order_staff']);
    await clear(people.staff2!.membershipId);
    await setRoles(tokens.owner!, people.staff2!.membershipId, ['order_staff'], 'trả lại');
  });

  it('ROL-06 / ROL-14 / ROL-15 an ineligible recipient is refused RECIPIENT_NOT_ELIGIBLE by the use case and by the trigger', async () => {
    for (const role of [HOLD, OUTCOME]) {
      const r = await grant(tokens.owner!, people.staff!.membershipId, role); // order_staff only
      expect([r.status, r.body.code], role).toEqual([409, 'RECIPIENT_NOT_ELIGIBLE']);
      await expect(directGrant(world.a.owner.id, people.staff!.membershipId, role)).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/O-17\/O-32/) });
    }
    for (const who of ['cs', 'admin', 'owner2'] as const) {
      const r = await grant(tokens.owner!, people[who]!.membershipId, FILE);
      expect([r.status, r.body.code], who).toEqual([409, 'RECIPIENT_NOT_ELIGIBLE']);
      await expect(directGrant(world.a.owner.id, people[who]!.membershipId, FILE)).rejects.toMatchObject({ code: '23000' });
    }
    expect(await codes(people.cs!.membershipId)).toEqual(['customer_service']);
  });

  it('ROL-08 / ROL-12 / ROL-13 only a shop owner grants or revokes; shop_manager and shop_admin are refused; an operator is refused; shop_manager gains no members.manage', async () => {
    const byManager = await grant(tokens.manager!, people.staff!.membershipId, FILE);
    expect(byManager.status).toBe(403);
    const byAdmin = await grant(tokens.admin!, people.staff!.membershipId, FILE);
    expect([byAdmin.status, byAdmin.body.code]).toEqual([403, 'GRANTOR_NOT_OWNER']);
    await expect(directGrant(people.admin!.id, people.staff!.membershipId, FILE)).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/O-29/) });
    expect((await grant(tokens.owner!, people.manager2!.membershipId, HOLD)).status).toBe(200);
    expect([(await revoke(tokens.admin!, people.manager2!.membershipId, HOLD)).body.code]).toEqual(['GRANTOR_NOT_OWNER']);
    expect((await revoke(tokens.manager!, people.manager2!.membershipId, HOLD)).status).toBe(403);
    expect(await codes(people.manager2!.membershipId)).toEqual([HOLD, 'shop_manager']);
    await clear(people.manager2!.membershipId);
    const operator: AuthContext = {
      userId: world.a.owner.id,
      tenantId: world.a.id,
      membershipId: world.a.owner.membershipId,
      scope: 'full',
      permissions: new Set(['members.manage']),
      totpEnabled: true,
      actor: { kind: 'operator', assignmentId: '00000000-0000-0000-0000-000000000000', homeTenantId: world.b.id },
    };
    await expect(h.app.get(GrantMemberRole).execute(operator, people.staff!.membershipId, FILE, 'qua vận hành')).rejects.toMatchObject({ code: 'OPERATOR_NOT_ALLOWED' });
    expect((await admin.query("SELECT 1 FROM system_role_template_permissions WHERE role_code = 'shop_manager' AND permission_code = 'members.manage'")).rowCount).toBe(0);
    expect((await admin.query('SELECT 1 FROM delegable_scopes WHERE permission_code = ANY($1)', [DEDICATED_PERMISSIONS])).rowCount).toBe(0);
  });

  it('ROL-09 / ROL-13 self-grant is refused by the use case and by the trigger; granted_by must be the acting user', async () => {
    const self = await grant(tokens.owner!, world.a.owner.membershipId, HOLD); // the owner is eligible, but not by himself
    expect([self.status, self.body.code]).toEqual([403, 'SELF_GRANT_NOT_ALLOWED']);
    await expect(directGrant(world.a.owner.id, world.a.owner.membershipId, HOLD)).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/O-27/) });
    await expect(directGrant(world.a.owner.id, people.staff!.membershipId, FILE, people.owner2!.id)).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/O-20/) });
    const noActor = admin.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id, granted_by) SELECT $1, $2, r.id, $4 FROM roles r WHERE r.tenant_id = $1 AND r.code = $3', [
      world.a.id,
      people.staff!.membershipId,
      FILE,
      world.a.owner.id,
    ]);
    await expect(noActor).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/O-20/) });
    expect(await codes(world.a.owner.membershipId)).toEqual(['shop_owner']);
    // A disabled member: MEMBER_NOT_ACTIVE in the use case, and the trigger refuses it too.
    const gone = await member('gone', ['order_staff']);
    await admin.query("UPDATE tenant_members SET status = 'disabled' WHERE id = $1", [gone.membershipId]);
    expect((await grant(tokens.owner!, gone.membershipId, FILE)).body.code).toBe('MEMBER_NOT_ACTIVE');
    await expect(directGrant(world.a.owner.id, gone.membershipId, FILE)).rejects.toMatchObject({ code: '23000', message: expect.stringMatching(/not an active member/) });
  });

  it('ROL-10 / ROL-29 every grant and revocation needs a reason and is audited with member, actor, roles before and after, action and reason; the chain verifies', async () => {
    expect((await grant(tokens.owner!, people.manager!.membershipId, OUTCOME, undefined)).status).toBe(200); // default reason
    expect((await grant(tokens.owner!, people.manager!.membershipId, OUTCOME, '')).status).toBe(400);
    expect((await revoke(tokens.owner!, people.manager!.membershipId, OUTCOME, ' ')).status).toBe(400);
    expect((await revoke(tokens.owner!, people.manager!.membershipId, OUTCOME, 'kết thúc ca')).status).toBe(200);
    const granted = (await audits('membership.role_granted', people.manager!.membershipId)).at(-1)!;
    const revoked = (await audits('membership.role_revoked', people.manager!.membershipId)).at(-1)!;
    expect(granted).toEqual({ actor_user_id: world.a.owner.id, data: { kind: 'GRANT', role: OUTCOME, recipientUserId: people.manager!.id, before: ['shop_manager'], after: [OUTCOME, 'shop_manager'], reason: 'phân công nhiệm vụ', ...FROM_REQUEST } });
    expect(revoked).toEqual({ actor_user_id: world.a.owner.id, data: { kind: 'REVOKE', role: OUTCOME, recipientUserId: people.manager!.id, before: [OUTCOME, 'shop_manager'], after: ['shop_manager'], reason: 'kết thúc ca', ...FROM_REQUEST } });
    expect(await codes(people.manager!.membershipId)).toEqual(['shop_manager']); // the row is gone; the history is the audit chain
    expect((await admin.query('SELECT * FROM audit_verify_chain($1)', [world.a.id])).rows[0].ok).toBe(true);
    await expect(admin.query("UPDATE audit_logs SET data = '{}' WHERE tenant_id = $1 AND action = 'membership.role_granted'", [world.a.id])).rejects.toBeDefined();
  });

  it('ROL-17 / ROL-22 one role of the group per member: ROLE_CONFLICT in the use case, the unique index on a direct insert, exclusive_group cannot be set; switching is revoke then grant', async () => {
    const m = people.manager!.membershipId;
    expect((await grant(tokens.owner!, m, FILE)).status).toBe(200);
    for (const role of [HOLD, OUTCOME]) {
      const r = await grant(tokens.owner!, m, role);
      expect([r.status, r.body.code], role).toEqual([409, 'ROLE_CONFLICT']);
      await expect(directGrant(world.a.owner.id, m, role)).rejects.toMatchObject({ code: '23505', constraint: 'tenant_member_roles_one_per_exclusive_group' });
    }
    expect((await revoke(tokens.owner!, m, FILE)).status).toBe(200);
    expect((await grant(tokens.owner!, m, HOLD)).status).toBe(200); // switching
    expect(await codes(m)).toEqual([HOLD, 'shop_manager']);
    // exclusive_group is the trigger's: a supplied value is overwritten, on insert and on update.
    await admin.query("UPDATE tenant_member_roles mr SET exclusive_group = 'carrier_duty' FROM roles r WHERE mr.membership_id = $1 AND r.tenant_id = mr.tenant_id AND r.id = mr.role_id AND r.code = 'shop_manager'", [m]);
    await admin.query("UPDATE tenant_member_roles mr SET exclusive_group = NULL FROM roles r WHERE mr.membership_id = $1 AND r.tenant_id = mr.tenant_id AND r.id = mr.role_id AND r.code = $2", [m, HOLD]);
    expect((await rows(m)).map((x) => [x.code, x.exclusive_group])).toEqual([
      [HOLD, 'carrier_duty'],
      ['shop_manager', null],
    ]);
    await clear(m);
  });

  it('ROL-18 / ROL-19 / ROL-25 / ROL-26 a member gives up their own role with the restricted token, a reason and an audit; no member id; no self-regrant; earlier records stay', async () => {
    const s = people.staff!;
    expect((await grant(tokens.owner!, s.membershipId, FILE)).status).toBe(200);
    // The role is privileged and staff has no TOTP: the same token is now restricted on every business route.
    const blocked = await h.http().get('/orders').set(bearer(tokens.staff!));
    expect([blocked.status, blocked.body.code]).toEqual([403, 'MFA_ENROLLMENT_REQUIRED']);
    const grantedBefore = await audits('membership.role_granted', s.membershipId);
    expect((await h.http().post('/me/dedicated-roles/revoke').send({ role: FILE, reason: 'x x x' })).status).toBe(401);
    // A member id in the body is ignored: it reaches only the caller (ROL-25).
    const r = await selfRevoke(tokens.staff!, FILE, 'không còn phụ trách', { membershipId: people.staff2!.membershipId });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ changed: true, member: { id: s.membershipId } });
    expect(await codes(s.membershipId)).toEqual(['order_staff']);
    expect((await audits('membership.role_revoked', s.membershipId)).at(-1)).toEqual({
      actor_user_id: s.id,
      data: { kind: 'SELF_REVOKE', role: FILE, recipientUserId: s.id, before: [FILE, 'order_staff'], after: ['order_staff'], reason: 'không còn phụ trách', ...FROM_REQUEST },
    });
    expect(await audits('membership.role_granted', s.membershipId)).toEqual(grantedBefore); // history kept
    // No self-regrant: no route, and the trigger refuses it.
    expect((await grant(tokens.staff!, s.membershipId, FILE)).status).toBe(403);
    await expect(directGrant(s.id, s.membershipId, FILE)).rejects.toMatchObject({ code: '23000' });
    expect((await h.http().get('/orders').set(bearer(tokens.staff!))).status).toBe(200); // not privileged any more
    expect((await selfRevoke(tokens.owner!, 'shop_owner')).body.code).toBe('NOT_A_DEDICATED_ROLE');
  });

  it('ROL-27 a restricted token reaches no other business route; the routes marked MfaEnrollmentAllowed are exactly the known ones', async () => {
    const s = people.staff!;
    expect((await grant(tokens.owner!, s.membershipId, FILE)).status).toBe(200);
    for (const res of [
      await grant(tokens.staff!, people.staff2!.membershipId, FILE),
      await revoke(tokens.staff!, people.staff2!.membershipId, FILE),
      await setRoles(tokens.staff!, people.staff2!.membershipId, ['order_staff'], 'thử'),
    ]) {
      expect(res.status).toBe(403);
      expect(res.body.code).toBe('MFA_ENROLLMENT_REQUIRED');
    }
    expect((await selfRevoke(tokens.staff!, FILE)).status).toBe(200);
    // Every `@MfaEnrollmentAllowed()` in the API source, with the method it marks.
    const src = path.join(__dirname, '../src');
    const marked: string[] = [];
    const walk = (dir: string) => {
      for (const e of readdirSync(dir, { withFileTypes: true })) {
        const p = path.join(dir, e.name);
        if (e.isDirectory()) walk(p);
        else if (p.endsWith('.ts')) {
          const text = readFileSync(p, 'utf8');
          for (const m of text.matchAll(/@MfaEnrollmentAllowed\(\)[\s\S]*?\n\s*(?:async\s+)?([a-zA-Z]+)\(/g)) marked.push(`${path.basename(p)}:${m[1]}`);
        }
      }
    };
    walk(src);
    expect(marked.sort()).toEqual(['auth.controller.ts:activate', 'auth.controller.ts:enroll', 'auth.controller.ts:logout', 'auth.controller.ts:me', 'auth.controller.ts:revokeOwnRole']);
  });

  it('ROL-21 two concurrent grants of two roles of the group to one member, 50 runs: exactly one succeeds, the other gets ROLE_CONFLICT; forced cases', async () => {
    const m = people.manager2!.membershipId;
    const tally = { [HOLD]: 0, [OUTCOME]: 0 };
    let overlapped = 0;
    let waitedRuns = 0;
    for (let n = 0; n < 50; n++) {
      const sampled = await sampleOverlap(admin, () => Promise.all([grant(tokens.owner!, m, HOLD), grant(tokens.owner!, m, OUTCOME)]));
      const [a, b] = sampled.value;
      if (sampled.overlapped) overlapped++;
      if (sampled.waited) waitedRuns++;
      const statuses = [a.status, b.status].sort();
      expect(statuses, `run ${n + 1}`).toEqual([200, 409]);
      expect([a, b].find((x) => x.status === 409)!.body.code, `run ${n + 1}`).toBe('ROLE_CONFLICT');
      const held = (await codes(m)).filter((c) => c !== 'shop_manager');
      expect(held, `run ${n + 1}`).toHaveLength(1);
      tally[held[0] as typeof HOLD]++;
      await clear(m);
    }
    console.log(`ROL-21: 50 runs, winner ${HOLD} ${tally[HOLD]} times, ${OUTCOME} ${tally[OUTCOME]} times; sampled: two open transactions at the same instant in ${overlapped} runs, a lock wait seen in ${waitedRuns} runs`);
    // A lock wait needs two transactions in conflict, so a series with none is not valid.
    expect(waitedRuns, 'no run of the series was seen waiting on a lock').toBeGreaterThan(0);
    // Forced: each role first; the second grant gets ROLE_CONFLICT.
    for (const [first, second] of [
      [HOLD, OUTCOME],
      [OUTCOME, HOLD],
    ]) {
      expect((await grant(tokens.owner!, m, first!)).status).toBe(200);
      expect((await grant(tokens.owner!, m, second!)).body.code).toBe('ROLE_CONFLICT');
      await clear(m);
    }
    // Forced: an uncommitted direct insert of one role, then a grant of the other through the use case, which waits on
    // the unique index and answers ROLE_CONFLICT once the direct insert commits.
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [world.a.id, world.a.owner.id]);
      await c.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id, granted_by) SELECT $1, $2, r.id, $3 FROM roles r WHERE r.tenant_id = $1 AND r.code = $4', [world.a.id, m, world.a.owner.id, HOLD]);
      const pid = (await c.query<{ pid: number }>('SELECT pg_backend_pid() AS pid')).rows[0]!.pid;
      const pending = grant(tokens.owner!, m, OUTCOME).then((r) => r);
      const deadline = Date.now() + 20_000;
      for (;;) {
        const w = await admin.query('SELECT 1 FROM pg_stat_activity WHERE $1 = ANY (pg_blocking_pids(pid))', [pid]);
        if (w.rowCount) break;
        if (Date.now() > deadline) throw new Error('the grant never waited on the direct insert');
        await new Promise((resolve) => setImmediate(resolve));
      }
      await c.query('COMMIT');
      const r = await pending;
      expect([r.status, r.body.code]).toEqual([409, 'ROLE_CONFLICT']);
    } finally {
      await c.query('ROLLBACK').catch(() => {});
      c.release();
    }
    expect(await codes(m)).toEqual([HOLD, 'shop_manager']);
    await clear(m);
  }, 120_000);

  it('ROL-24 the database keeps the four permissions in their dedicated roles and nothing else in those roles; the roles cannot be renamed or deleted', async () => {
    const role = async (code: string) => (await admin.query<{ id: string }>('SELECT id FROM roles WHERE tenant_id = $1 AND code = $2', [world.a.id, code])).rows[0]!.id;
    for (const perm of DEDICATED_PERMISSIONS) {
      await expect(admin.query('INSERT INTO role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, $3)', [world.a.id, await role('shop_manager'), perm])).rejects.toMatchObject({
        code: '23000',
        message: expect.stringMatching(/A-2/),
      });
    }
    await expect(admin.query("INSERT INTO role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, 'orders.read')", [world.a.id, await role(FILE)])).rejects.toMatchObject({
      code: '23000',
      message: expect.stringMatching(/A-1/),
    });
    await expect(admin.query("INSERT INTO role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, 'carrier.reconciliation.resolve')", [world.a.id, await role(HOLD)])).rejects.toMatchObject({ code: '23000' });
    const custom = (await admin.query<{ id: string }>("INSERT INTO roles (tenant_id, code, name) VALUES ($1, $2, 'custom') RETURNING id", [world.a.id, `custom_${randomBytes(3).toString('hex')}`])).rows[0]!.id;
    await expect(admin.query("INSERT INTO role_permissions (tenant_id, role_id, permission_code) VALUES ($1, $2, 'batches.submit_file_b')", [world.a.id, custom])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query("UPDATE roles SET code = 'renamed_role' WHERE id = $1", [await role(FILE)])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query('UPDATE roles SET is_system = false WHERE id = $1', [await role(HOLD)])).rejects.toMatchObject({ code: '23000' });
    await expect(admin.query('DELETE FROM roles WHERE id = $1', [await role(OUTCOME)])).rejects.toMatchObject({ code: '23000' });
    await admin.query("UPDATE roles SET name = 'Tên mới' WHERE id = $1", [await role(OUTCOME)]); // the name may change
  });

  it('OPR-03 the carrier roles stay inside their shop: no member or role of another shop can be used, by the routes or in the database, and a shop sees only its own', async () => {
    const ownerB = (await login(h, world.b.owner, world.b.slug)).accessToken;
    expect((await grant(tokens.owner!, world.b.staff.membershipId, FILE)).status).toBe(404);
    expect((await revoke(tokens.owner!, world.b.staff.membershipId, FILE)).status).toBe(404);
    expect((await grant(ownerB, world.b.staff.membershipId, FILE)).status).toBe(200);
    expect((await revoke(tokens.owner!, world.b.staff.membershipId, FILE)).status).toBe(404);
    expect(await codes(world.b.staff.membershipId)).toContain(FILE);

    const roleOf = async (tenantId: string) => (await admin.query<{ id: string }>('SELECT id FROM roles WHERE tenant_id = $1 AND code = $2', [tenantId, FILE])).rows[0]!.id;
    const [roleA, roleB] = [await roleOf(world.a.id), await roleOf(world.b.id)];
    const mixed = [
      [world.a.id, world.b.staff.membershipId, roleA], // the member of another shop
      [world.a.id, world.a.staff.membershipId, roleB], // the role of another shop
      [world.b.id, world.a.staff.membershipId, roleB],
    ];
    for (const row of mixed)
      await expect(asUser(world.a.owner.id, 'INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id, granted_by) VALUES ($1, $2, $3, $4)', [...row, world.a.owner.id]), JSON.stringify(row)).rejects.toMatchObject({ code: expect.stringMatching(/^(23000|23503)$/) });

    const seen = await h.app.get(TransactionRunner).inTenant({ tenantId: world.a.id, userId: null }, async (t) => ({
      roles: await queryMany(t, z.object({ tenant_id: z.string() }), 'SELECT DISTINCT tenant_id FROM roles WHERE code = $1', [FILE]),
      assigned: await queryMany(t, z.object({ tenant_id: z.string() }), 'SELECT DISTINCT tenant_id FROM tenant_member_roles WHERE membership_id = ANY($1::uuid[])', [[world.b.staff.membershipId, world.a.staff.membershipId]]),
    }));
    expect(seen).toEqual({ roles: [{ tenant_id: world.a.id }], assigned: [{ tenant_id: world.a.id }] });
    await clear(world.b.staff.membershipId);
  });
});
