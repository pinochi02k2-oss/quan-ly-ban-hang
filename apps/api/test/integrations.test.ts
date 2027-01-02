import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { signSimulatedWebhook } from '../src/modules/integrations/infrastructure/adapters/facebook-page-sim/webhook-source';
import { webhookSourcesFor } from '../src/modules/integrations/integrations.module';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { ruleFor } from './support/simulator-rule';
import { createWorld, type World } from './support/world';

const SECRET = 'sim-webhook-secret-0123456789';

describe('social accounts, credential vault and webhook intake (INTEGRATION_SPECIFICATION §2, ADR-010)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let ownerB: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'int');
    h = await createHarness();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    ownerB = (await login(h, world.b.owner, world.b.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const connect = (body: object, token = owner) => h.http().post('/social-accounts').set(bearer(token)).send(body);
  const simPage = async (token = owner) => {
    const pageId = `page-${randomUUID().slice(0, 8)}`;
    const res = await connect({ platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Shop Live', simulated: true, webhookSecret: SECRET }, token);
    expect(res.status, JSON.stringify(res.body)).toBe(201);
    return { pageId, id: (res.body as { id: string }).id };
  };
  const event = (pageId: string, over: Partial<{ eventId: string; sentAt: string }> = {}) =>
    JSON.stringify({ eventId: over.eventId ?? randomUUID(), pageId, sentAt: over.sentAt ?? new Date(h.clock.now()).toISOString(), type: 'live_comment', data: { text: 'A12 size M' } });
  const deliver = (raw: string, signature = signSimulatedWebhook(raw, SECRET), provider = 'facebook_page_sim') =>
    h.http().post(`/webhooks/${provider}`).set('Content-Type', 'application/json').set('X-Sim-Signature-256', signature).send(raw);

  it('INT-01 honesty rule: a real Facebook/TikTok connection is refused until sandbox-verified; MANUAL and simulated are allowed', async () => {
    const real = await connect({ platform: 'FACEBOOK_PAGE', externalId: 'real-page-1', displayName: 'Real', webhookSecret: SECRET });
    expect(real.status).toBe(409);
    expect(real.body.code).toBe('INTEGRATION_NOT_VERIFIED');
    expect((await connect({ platform: 'TIKTOK_SHOP', externalId: 'tt-1', displayName: 'TT' })).body.code).toBe('INTEGRATION_NOT_VERIFIED');
    expect((await connect({ platform: 'MANUAL', externalId: `manual-${randomUUID().slice(0, 6)}`, displayName: 'Nhập tay' })).status).toBe(201);
    expect((await connect({ platform: 'MANUAL', externalId: 'm-sim', displayName: 'x', simulated: true })).body.code).toBe('MANUAL_ACCOUNTS_ARE_REAL');
    expect((await connect({ platform: 'FACEBOOK_PAGE', externalId: 'sim-no-secret', displayName: 'x', simulated: true })).body.code).toBe('WEBHOOK_SECRET_REQUIRED');
    // Simulators are never bound in production (SIM-01), and both new tables carry the SIM-02 guard.
    expect(webhookSourcesFor(await ruleFor('production'))).toEqual([]);
    expect(webhookSourcesFor(await ruleFor('test')).map((s) => [s.provider, s.simulated])).toEqual([['facebook_page_sim', true]]);
    const guards = await admin.query<{ t: string }>("SELECT tgrelid::regclass::text AS t FROM pg_trigger WHERE tgname = 'simulation_guard' AND tgrelid::regclass::text IN ('social_accounts', 'webhook_events') ORDER BY 1");
    expect(guards.rows.map((r) => r.t)).toEqual(['social_accounts', 'webhook_events']);
  });

  it('INT-02 secrets are write-only: never returned, sealed at rest, unreadable by the runtime role, and every reveal is logged', async () => {
    const { id, pageId } = await simPage();
    const list = await h.http().get('/social-accounts').set(bearer(owner));
    expect(JSON.stringify(list.body)).not.toContain(SECRET);
    expect(list.body.items.find((a: { id: string }) => a.id === id)).toMatchObject({ hasWebhookSecret: true, isSimulated: true, status: 'active' });
    const row = await admin.query<{ ciphertext: string }>('SELECT ciphertext FROM integration_credentials WHERE owner_id = $1', [id]);
    expect(row.rows[0]!.ciphertext).toMatch(/^v1\./);
    expect(row.rows[0]!.ciphertext).not.toContain(SECRET);
    const app = new pg.Client({ connectionString: inject('appUrl') });
    await app.connect();
    try {
      await app.query('BEGIN');
      await app.query("SELECT set_config('app.tenant_id', $1, true)", [world.a.id]);
      await expect(app.query('SELECT ciphertext FROM integration_credentials')).rejects.toMatchObject({ code: '42501' });
      await app.query('ROLLBACK');
    } finally {
      await app.end();
    }
    expect((await deliver(event(pageId))).status).toBe(200);
    const log = await admin.query("SELECT reason FROM credential_access_log l JOIN integration_credentials c ON c.id = l.credential_id WHERE c.owner_id = $1", [id]);
    expect(log.rows).toEqual([{ reason: 'webhook_verify:facebook_page_sim' }]);
  });

  it('INT-03 a page is active in one shop only; the refusal does not say which shop', async () => {
    const { pageId, id } = await simPage();
    const taken = await connect({ platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Copy', simulated: true, webhookSecret: SECRET }, ownerB);
    expect(taken.status).toBe(409);
    expect(taken.body.code).toBe('SOCIAL_ACCOUNT_UNAVAILABLE');
    expect(JSON.stringify(taken.body)).not.toContain(world.a.id);
    expect((await h.http().post(`/social-accounts/${id}/disconnect`).set(bearer(owner))).status).toBe(200);
    expect((await connect({ platform: 'FACEBOOK_PAGE', externalId: pageId, displayName: 'Now mine', simulated: true, webhookSecret: SECRET }, ownerB)).status).toBe(201);
  });

  it('CMT-04 webhooks: valid → stored for the right shop with an outbox event; bad signature or outside the replay window → 401', async () => {
    const { pageId, id } = await simPage();
    const raw = event(pageId);
    const ok = await deliver(raw);
    expect(ok.status, JSON.stringify(ok.body)).toBe(200);
    expect(ok.body.status).toBe('accepted');
    const stored = await admin.query('SELECT tenant_id, social_account_id, is_simulated, event_type FROM webhook_events WHERE id = $1', [ok.body.id]);
    expect(stored.rows[0]).toEqual({ tenant_id: world.a.id, social_account_id: id, is_simulated: true, event_type: 'live_comment' });
    const outbox = await admin.query("SELECT 1 FROM outbox_events WHERE tenant_id = $1 AND topic = 'webhook.received' AND payload->>'webhookEventId' = $2", [world.a.id, ok.body.id]);
    expect(outbox.rowCount).toBe(1);

    const forged = await deliver(event(pageId), signSimulatedWebhook(raw, 'wrong-secret-0123456789'));
    expect(forged.status).toBe(401);
    expect(forged.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');
    const tampered = await deliver(raw.replace('A12', 'B99'), signSimulatedWebhook(raw, SECRET));
    expect(tampered.body.code).toBe('WEBHOOK_SIGNATURE_INVALID');
    const old = event(pageId, { sentAt: new Date(h.clock.now() - 6 * 60_000).toISOString() });
    const stale = await deliver(old);
    expect(stale.status).toBe(401);
    expect(stale.body.code).toBe('WEBHOOK_STALE');
    expect((await deliver(event(pageId), 'sha256=nothex')).status).toBe(401);
    expect((await deliver('{not json')).status).toBe(400);
    expect((await deliver(raw, undefined, 'facebook_page_real')).status).toBe(404);
  });

  it('CMT-01 a repeated delivery of the same provider event is stored once', async () => {
    const { pageId } = await simPage();
    const eventId = randomUUID();
    const raw = event(pageId, { eventId });
    expect((await deliver(raw)).body.status).toBe('accepted');
    const again = await deliver(raw);
    expect(again.status).toBe(200);
    expect(again.body.status).toBe('duplicate');
    expect((await admin.query('SELECT 1 FROM webhook_events WHERE provider_event_id = $1', [eventId])).rowCount).toBe(1);
  });

  it('INT-04 unknown or disconnected pages are ignored (202, nothing stored) and their secrets are revoked', async () => {
    const unknown = await deliver(event('page-nobody-has'));
    expect(unknown.status).toBe(202);
    expect(unknown.body.status).toBe('ignored');
    const { pageId, id } = await simPage();
    await h.http().post(`/social-accounts/${id}/disconnect`).set(bearer(owner));
    const eventId = randomUUID();
    const after = await deliver(event(pageId, { eventId }));
    expect(after.status).toBe(202);
    expect((await admin.query('SELECT 1 FROM webhook_events WHERE provider_event_id = $1', [eventId])).rowCount).toBe(0);
    const creds = await admin.query('SELECT revoked_at FROM integration_credentials WHERE owner_id = $1', [id]);
    expect(creds.rows.every((r: { revoked_at: Date | null }) => r.revoked_at !== null)).toBe(true);
    expect((await h.http().post(`/social-accounts/${id}/disconnect`).set(bearer(owner))).body.code).toBe('ALREADY_DISCONNECTED');
  });

  it("INT-05 tenant B's page events never reach tenant A", async () => {
    const b = await simPage(ownerB);
    const res = await deliver(event(b.pageId));
    expect(res.body.status).toBe('accepted');
    const row = await admin.query<{ tenant_id: string }>('SELECT tenant_id FROM webhook_events WHERE id = $1', [res.body.id]);
    expect(row.rows[0]!.tenant_id).toBe(world.b.id);
    const listA = await h.http().get('/social-accounts').set(bearer(owner));
    expect(JSON.stringify(listA.body)).not.toContain(b.pageId);
  });

  it('CON-01 consent is append-only; the latest decision per purpose and channel is the current state', async () => {
    const c = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Chị Hoa' })).body as { id: string }).id;
    const grant = await h.http().post(`/customers/${c}/consents`).set(bearer(owner)).send({ purpose: 'ORDER_UPDATES', channel: 'ZALO', action: 'GRANTED', noticeVersion: 'privacy-v1', evidenceRef: 'live-2026-11-27#c123' });
    expect(grant.status, JSON.stringify(grant.body)).toBe(201);
    const withdraw = await h.http().post(`/customers/${c}/consents`).set(bearer(owner)).send({ purpose: 'ORDER_UPDATES', channel: 'ZALO', action: 'WITHDRAWN', noticeVersion: 'privacy-v1' });
    expect(withdraw.body.current).toEqual([expect.objectContaining({ purpose: 'ORDER_UPDATES', channel: 'ZALO', granted: false })]);
    const state = await h.http().get(`/customers/${c}/consents`).set(bearer(owner));
    expect(state.body.history).toHaveLength(2);
    const grants = await admin.query("SELECT has_table_privilege('lsc_app', 'consent_records', 'UPDATE') AS u, has_table_privilege('lsc_app', 'consent_records', 'DELETE') AS d");
    expect(grants.rows[0]).toEqual({ u: false, d: false });
  });
});
