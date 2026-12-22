import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest';
import { TransactionRunner } from '../src/shared/application/transaction';
import { LiveRepository } from '../src/modules/live/application/ports';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { approvedScenario } from './support/flows';
import { bearer, createHarness, login, type Harness } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { createWorld, type World } from './support/world';

/**
 * 11.G (ADR-016 §3.9): imported comments take the flag of their social account. The file has a database of its own,
 * because SIMC-05 labels the environment `production`, which every other test on the same database would see.
 */
describe('simulated flag on imported comments (11.G, ADR-016 §3.9)', () => {
  let isolated: IsolatedDatabase | undefined;
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let owner: string;
  let staff: string;
  let simulatedId: string;
  let manualId: string;

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('simimport');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 4 });
    world = await createWorld(admin, 'simc');
    h = await createHarness({ databaseUrl: isolated.appUrl });
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const connect = async (body: object) => {
      const r = await h.http().post('/social-accounts').set(bearer(owner)).send(body);
      expect(r.status, JSON.stringify(r.body)).toBe(201);
      return (r.body as { id: string }).id;
    };
    simulatedId = await connect({ platform: 'FACEBOOK_PAGE', externalId: `page-${randomUUID().slice(0, 8)}`, displayName: 'Trang mô phỏng', simulated: true, webhookSecret: 'sim-webhook-secret-0123456789' });
    manualId = await connect({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' });
  });
  afterAll(async () => {
    try {
      await h?.close();
    } finally {
      try {
        await admin?.end();
      } finally {
        await isolated?.drop();
      }
    }
  });

  /** A LIVE livestream of the account, selling code B7. */
  const startLive = async (socialAccountId: string) => {
    const sfx = randomUUID().slice(0, 6);
    const product = (await h.http().post('/products').set(bearer(owner)).send({ name: `Quần ${sfx}`, variants: [{ sku: `B7-${sfx}`, price: '200000', sellableQty: 20 }] })).body as { id: string };
    const live = await h.http().post('/livestreams').set(bearer(owner)).send({ socialAccountId, title: `Live ${sfx}` });
    expect(live.status, JSON.stringify(live.body)).toBe(201);
    const id = (live.body as { id: string }).id;
    expect((await h.http().post(`/livestreams/${id}/items`).set(bearer(owner)).send({ liveCode: 'B7', productId: product.id })).status).toBe(201);
    expect((await h.http().post(`/livestreams/${id}/start`).set(bearer(owner))).status).toBe(200);
    return id;
  };
  const importInto = (live: string, body: object) => h.http().post(`/livestreams/${live}/comments/import`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send(body);
  const stored = async (live: string) =>
    (await admin.query<{ author_name: string; platform: string; is_simulated: boolean }>('SELECT author_name, platform, is_simulated FROM live_comments WHERE livestream_id = $1 ORDER BY author_name', [live])).rows;

  it('SIMC-01 CSV into a simulated account: every comment is stored and returned as simulated', async () => {
    const live = await startLive(simulatedId);
    const r = await importInto(live, { csv: `comment_id,author_name,text\nfb-${randomUUID()},An,B7\n,Binh,B7` });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(r.body).toMatchObject({ outcomes: ['new', 'new'], ordered: 2 });
    expect(await stored(live)).toEqual([
      { author_name: 'An', platform: 'FACEBOOK_PAGE', is_simulated: true },
      { author_name: 'Binh', platform: 'MANUAL', is_simulated: true },
    ]);
    const listed = (await h.http().get(`/livestreams/${live}/comments`).set(bearer(owner))).body.items as { isSimulated: boolean }[];
    expect(listed.map((c) => c.isSimulated)).toEqual([true, true]);
  });

  it('SIMC-02 JSON into a simulated account: simulated with and without a platform id', async () => {
    const live = await startLive(simulatedId);
    const r = await importInto(live, { comments: [{ platformCommentId: `fb-${randomUUID()}`, authorName: 'An', text: 'B7' }, { authorName: 'Binh', text: 'B7' }] });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    expect(await stored(live)).toEqual([
      { author_name: 'An', platform: 'FACEBOOK_PAGE', is_simulated: true },
      { author_name: 'Binh', platform: 'MANUAL', is_simulated: true },
    ]);
  });

  it('SIMC-03 into a MANUAL account: real', async () => {
    const live = await startLive(manualId);
    expect((await importInto(live, { comments: [{ authorName: 'An', text: 'B7' }] })).status).toBe(200);
    expect((await importInto(live, { csv: 'author_name,text\nBinh,B7' })).status).toBe(200);
    expect((await stored(live)).map((c) => c.is_simulated)).toEqual([false, false]);
  });

  it('SIMC-04 the caller cannot choose the flag: a field in the JSON form or a CSV column has no effect', async () => {
    const simulated = await startLive(simulatedId);
    const manual = await startLive(manualId);
    for (const [live, claimed, expected] of [
      [simulated, false, true],
      [manual, true, false],
    ] as const) {
      const json = await importInto(live, { isSimulated: claimed, comments: [{ authorName: 'An', text: 'B7', isSimulated: claimed, is_simulated: claimed }] });
      expect(json.status, JSON.stringify(json.body)).toBe(200);
      const csv = await importInto(live, { csv: `author_name,text,is_simulated,isSimulated\nBinh,B7,${claimed},${claimed}` });
      expect(csv.status, JSON.stringify(csv.body)).toBe(200);
      expect((await stored(live)).map((c) => c.is_simulated)).toEqual([expected, expected]);
    }
  });

  it('SIMC-06 another 42501 during the insert (row-level security) is not reported as a simulator refusal', async () => {
    const foreign = (await admin.query<{ id: string }>('SELECT id FROM livestreams WHERE tenant_id = $1 LIMIT 1', [world.b.id])).rows[0]!.id;
    const err: unknown = await h.app
      .get(TransactionRunner)
      .inTenant({ tenantId: world.a.id, userId: null }, (t) =>
        h.app.get(LiveRepository).insertComment(t, {
          tenantId: world.b.id, // not the shop of this transaction
          livestreamId: foreign,
          platform: 'MANUAL',
          platformCommentId: `rls-${randomUUID()}`,
          authorPlatformId: 'x',
          authorName: 'x',
          rawText: 'B7',
          platformCreatedAt: null,
          webhookEventId: null,
          isSimulated: true,
        }),
      )
      .then(
        () => undefined,
        (e: unknown) => e,
      );
    expect(err).toMatchObject({ code: '42501' });
    expect((err as Error).message).toContain('row-level security');
  });

  it('SIMC-07 a row stored as real before the change keeps its flag when imported again or edited', async () => {
    const live = await startLive(simulatedId);
    const old = { platformCommentId: `old-${randomUUID()}`, authorPlatformId: 'an', authorName: 'An', text: 'B7' };
    expect((await importInto(live, { comments: [old] })).body.outcomes).toEqual(['new']);
    // What the old code stored. The import itself must have stored `true`, or this proves nothing.
    expect((await admin.query('UPDATE live_comments SET is_simulated = false WHERE livestream_id = $1 AND is_simulated', [live])).rowCount).toBe(1);
    expect((await importInto(live, { comments: [old] })).body.outcomes).toEqual(['duplicate']);
    expect((await importInto(live, { comments: [{ ...old, text: 'B7 x2' }] })).body.outcomes).toEqual(['edited_after_order']);
    expect(await stored(live)).toEqual([{ author_name: 'An', platform: 'FACEBOOK_PAGE', is_simulated: false }]);
  });

  it('SIMC-07 the export version follows the account, not old comment flags, and is refused for a real carrier account', async () => {
    const s = await approvedScenario(h, admin, {
      tenantId: world.a.id,
      owner,
      staff,
      socialAccountId: simulatedId,
      beforeEnd: async (live) => {
        expect((await admin.query('UPDATE live_comments SET is_simulated = false WHERE livestream_id = $1 AND is_simulated', [live])).rowCount).toBe(3);
      },
    });
    expect((await stored(s.live)).map((c) => c.is_simulated)).toEqual([false, false, false]);
    expect((await admin.query('SELECT is_simulated FROM order_export_versions WHERE id = $1', [s.versionId])).rows).toEqual([{ is_simulated: true }]);

    const created = await h
      .http()
      .post('/shipping-accounts')
      .set(bearer(owner))
      .send({ carrierCode: 'GHTK', displayName: 'GHTK mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } });
    expect(created.status, JSON.stringify(created.body)).toBe(201);
    const simulatedCarrier = created.body as ShippingAccountRow;
    // The API refuses a real account until its carrier is verified, so it is inserted directly.
    const real = (
      await admin.query<{ id: string }>(
        `INSERT INTO shipping_accounts (tenant_id, carrier_code, display_name, is_simulated, pickup_enc, pickup_province, pickup_ward, default_service, created_by)
         SELECT tenant_id, carrier_code, 'GHTK thật', false, pickup_enc, pickup_province, pickup_ward, default_service, created_by FROM shipping_accounts WHERE id = $1 RETURNING id`,
        [simulatedCarrier.id],
      )
    ).rows[0]!.id;
    const dispatch = () => h.http().post(`/export-versions/${s.versionId}/dispatch`).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send({ shippingAccountId: real });

    // No adapter is bound for a real account yet, which refuses first. A stand-in lets the check itself be reached.
    expect((await dispatch()).body.code).toBe('CARRIER_ADAPTER_UNAVAILABLE');
    const adapters = h.app.get(CarrierAdapters);
    const standIn = adapters.for(simulatedCarrier);
    expect(standIn).toBeDefined();
    const spy = vi.spyOn(adapters, 'for').mockReturnValue(standIn);
    try {
      const refused = await dispatch();
      expect([refused.status, refused.body.code]).toEqual([409, 'SIMULATED_DATA_TO_REAL_CARRIER']);
    } finally {
      spy.mockRestore();
    }
    expect((await admin.query('SELECT 1 FROM carrier_dispatches WHERE version_id = $1', [s.versionId])).rowCount).toBe(0);
  });

  it('SIMC-05 in a database labelled production, importing into a simulated account is refused and leaves nothing', async () => {
    const simulated = await startLive(simulatedId);
    const manual = await startLive(manualId);
    const known = { platformCommentId: `known-${randomUUID()}`, authorName: 'An', text: 'B7' };
    expect((await importInto(simulated, { comments: [known] })).status).toBe(200);
    const counts = async () =>
      (
        await admin.query(
          `SELECT (SELECT count(*)::int FROM live_comments WHERE tenant_id = $1) AS comments,
                  (SELECT count(*)::int FROM customers WHERE tenant_id = $1) AS customers,
                  (SELECT count(*)::int FROM orders WHERE tenant_id = $1) AS orders,
                  (SELECT count(*)::int FROM order_items WHERE tenant_id = $1) AS items,
                  (SELECT count(*)::int FROM audit_logs WHERE tenant_id = $1) AS audit,
                  (SELECT count(*)::int FROM outbox_events WHERE tenant_id = $1) AS outbox`,
          [world.a.id],
        )
      ).rows[0] as Record<string, number>;
    const before = await counts();
    await admin.query("UPDATE deployment_environment SET environment = 'production'");
    try {
      for (const body of [
        { comments: [{ platformCommentId: `new-${randomUUID()}`, authorName: 'Binh', text: 'B7' }, { authorName: 'Chi', text: 'B7' }] },
        { csv: 'author_name,text\nDung,B7' },
        { comments: [known] }, // already stored: the guard fires before the duplicate is recognised
      ]) {
        const r = await importInto(simulated, body);
        expect([r.status, r.body.code], JSON.stringify(r.body)).toEqual([409, 'SIMULATION_NOT_ALLOWED']);
        expect(await counts()).toEqual(before);
      }
      const real = await importInto(manual, { comments: [{ authorName: 'Em', text: 'B7' }] });
      expect(real.status, JSON.stringify(real.body)).toBe(200); // real data is still accepted
    } finally {
      await admin.query("UPDATE deployment_environment SET environment = 'development'");
    }
  });
});
