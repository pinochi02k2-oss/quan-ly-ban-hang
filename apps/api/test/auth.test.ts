import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { signJwt } from '../src/shared/infrastructure/security/jwt';
import { totp } from '../src/shared/infrastructure/security/totp';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('authentication, sessions and mandatory 2FA', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'auth');
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const post = (path: string, body: object, token?: string) => {
    const r = h.http().post(path);
    return (token ? r.set(bearer(token)) : r).send(body);
  };

  it('rejects bad credentials with one indistinguishable error', async () => {
    const wrongPw = await post('/auth/login', { email: world.a.staff.email, password: 'wrong-password', tenant: world.a.slug });
    const unknown = await post('/auth/login', { email: 'nobody@example.test', password: 'whatever-123', tenant: world.a.slug });
    const otherTenant = await post('/auth/login', { email: world.a.staff.email, password: world.a.staff.password, tenant: world.b.slug });
    for (const r of [wrongPw, unknown, otherTenant]) {
      expect(r.status).toBe(401);
      expect(r.body.code).toBe('INVALID_CREDENTIALS');
      expect(r.headers['content-type']).toContain('application/problem+json');
    }
  });

  it('non-privileged staff log in with password only', async () => {
    const res = await post('/auth/login', { email: world.a.staff.email, password: world.a.staff.password, tenant: world.a.slug });
    expect(res.body.status).toBe('ok');
    const me = await h.http().get('/me').set(bearer(res.body.accessToken));
    expect(me.status).toBe(200);
    expect(me.body).toMatchObject({ userId: world.a.staff.id, tenantId: world.a.id, scope: 'full' });
    expect(me.body.permissions).toContain('orders.manage');
    expect(me.body.permissions).not.toContain('members.read');
    expect((await h.http().get('/members').set(bearer(res.body.accessToken))).status).toBe(403);
  });

  it('privileged users must enroll TOTP before anything else', async () => {
    const owner = world.a.owner;
    const res = await post('/auth/login', { email: owner.email, password: owner.password, tenant: world.a.slug });
    expect(res.body.status).toBe('mfa_enrollment_required');
    const restricted = res.body.accessToken;

    const blocked = await h.http().get('/members').set(bearer(restricted));
    expect(blocked.status).toBe(403);
    expect(blocked.body.code).toBe('MFA_ENROLLMENT_REQUIRED');

    const enroll = await post('/auth/mfa/enroll', {}, restricted);
    expect(enroll.status).toBe(200);
    expect(enroll.body.otpauthUrl).toMatch(/^otpauth:\/\/totp\//);

    expect((await post('/auth/mfa/activate', { code: '000000' }, restricted)).status).toBe(401);

    // login() helper finishes enrollment with a correct code and returns a full session.
    const session = await login(h, owner, world.a.slug).catch(() => null);
    expect(session).not.toBeNull();
    expect((await h.http().get('/members').set(bearer(session!.accessToken))).status).toBe(200);
  });

  it('enrolled users get an MFA challenge; codes cannot be replayed', async () => {
    const owner = world.a.owner;
    expect(owner.totpSecret).toBeDefined();
    h.clock.advance(30_000);
    const code = totp(owner.totpSecret!, h.clock.now());

    const first = await post('/auth/login', { email: owner.email, password: owner.password, tenant: world.a.slug });
    expect(first.body.status).toBe('mfa_required');
    expect((await post('/auth/login/mfa', { mfaToken: first.body.mfaToken, code })).status).toBe(200);

    const second = await post('/auth/login', { email: owner.email, password: owner.password, tenant: world.a.slug });
    const replay = await post('/auth/login/mfa', { mfaToken: second.body.mfaToken, code });
    expect(replay.status).toBe(401);

    expect((await post('/auth/login/mfa', { mfaToken: 'garbage', code: '123456' })).status).toBe(401);
  });

  it('rotates refresh tokens and revokes the family when an old token is reused', async () => {
    const s1 = await login(h, world.b.staff, world.b.slug);
    const r1 = await post('/auth/refresh', { refreshToken: s1.refreshToken });
    expect(r1.status).toBe(200);
    expect(r1.body.refreshToken).not.toBe(s1.refreshToken);

    const reuse = await post('/auth/refresh', { refreshToken: s1.refreshToken });
    expect(reuse.status).toBe(401);
    // The legitimate-looking newest token is now revoked too.
    expect((await post('/auth/refresh', { refreshToken: r1.body.refreshToken })).status).toBe(401);

    const evt = await admin.query("SELECT 1 FROM audit_logs WHERE tenant_id = $1 AND action = 'auth.refresh.reuse_detected'", [world.b.id]);
    // Both presentations of a revoked token (the stolen old one, then the family-revoked new one) are logged.
    expect(evt.rowCount).toBe(2);
  });

  it('logout revokes refresh tokens', async () => {
    const s = await login(h, world.b.staff, world.b.slug);
    const out = await h.http().post('/auth/logout').set(bearer(s.accessToken));
    expect(out.status).toBe(204);
    expect((await post('/auth/refresh', { refreshToken: s.refreshToken })).status).toBe(401);
  });

  it('disabling a membership cuts off an already-issued access token immediately', async () => {
    const s = await login(h, world.b.admin, world.b.slug);
    expect((await h.http().get('/me').set(bearer(s.accessToken))).status).toBe(200);
    await admin.query("UPDATE tenant_members SET status = 'disabled' WHERE id = $1", [world.b.admin.membershipId]);
    expect((await h.http().get('/me').set(bearer(s.accessToken))).status).toBe(401);
    await admin.query("UPDATE tenant_members SET status = 'active' WHERE id = $1", [world.b.admin.membershipId]);
  });

  it('gaining a privileged role forces 2FA enrollment on the next request', async () => {
    const staff = world.a.staff;
    const s = await login(h, staff, world.a.slug);
    const ownerSession = await login(h, world.a.owner, world.a.slug);
    const grant = await h
      .http()
      .put(`/members/${staff.membershipId}/roles`)
      .set(bearer(ownerSession.accessToken))
      .send({ roles: ['order_staff', 'finance_reviewer'], reason: 'cấp quyền tài chính' }); // a reason is required since 11.B.2 (Y-3)
    expect(grant.status).toBe(200);
    const res = await h.http().get('/audit-logs').set(bearer(s.accessToken));
    expect(res.status).toBe(403);
    expect(res.body.code).toBe('MFA_ENROLLMENT_REQUIRED');
    // restore
    await h.http().put(`/members/${staff.membershipId}/roles`).set(bearer(ownerSession.accessToken)).send({ roles: ['order_staff'], reason: 'trả lại' });
  });

  it('rejects forged, tampered and alg=none tokens', async () => {
    const s = await login(h, world.b.staff, world.b.slug);
    const [hdr, body] = s.accessToken.split('.');
    const claims = JSON.parse(Buffer.from(body!, 'base64url').toString());
    const tampered = `${hdr}.${Buffer.from(JSON.stringify({ ...claims, tid: world.a.id })).toString('base64url')}.${s.accessToken.split('.')[2]}`;
    const none = `${Buffer.from(JSON.stringify({ alg: 'none', typ: 'JWT' })).toString('base64url')}.${body}.`;
    const forged = signJwt({ ...claims, tid: world.a.id }, 'not-the-server-secret-but-long-enough-xx');
    for (const t of [tampered, none, forged, 'not-a-jwt']) {
      expect((await h.http().get('/me').set(bearer(t))).status).toBe(401);
    }
    expect((await h.http().get('/me')).status).toBe(401);
  });
});
