import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { containsContactData } from '../src/shared/domain/contact-data';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

/** Regression tests for the Phase 10.1 internal security review (docs/phase-10/SECURITY_REVIEW.md). */
describe('security review findings (10.1)', () => {
  it('SR-03 notes with contact data are recognised: phones in every spelling, e-mails, account numbers; ordinary notes pass', () => {
    for (const t of ['gọi 0912 345 678 không được', 'sđt +84912345678', 'mail lan@gmail.com', 'STK 0123456789012', 'số 0912.345.678']) expect(containsContactData(t), t).toBe(true);
    for (const t of ['Gọi 3 lần không nghe máy', 'Đã gọi bưu cục, hẹn giao chiều nay', 'hoàn 2 đơn trong tháng 11', 'mã A12 x2']) expect(containsContactData(t), t).toBe(false);
  });

  describe('over HTTP', () => {
    let admin: pg.Pool;
    let h: Harness;
    let world: World;
    let owner: string;

    beforeAll(async () => {
      admin = adminPool();
      world = await createWorld(admin, 'sec');
      h = await createHarness();
      owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    });
    afterAll(async () => {
      await h?.close();
      await admin?.end();
    });

    it('SR-05 bodies up to the largest accepted input reach validation (no 413 at 100 kB); larger ones are refused', async () => {
      const big = await h
        .http()
        .post('/customers')
        .set(bearer(owner))
        .send({ displayName: 'x'.repeat(300_000) });
      expect(big.status).toBe(400); // validation answered, the body was read
      const huge = await h
        .http()
        .post('/customers')
        .set(bearer(owner))
        .send({ displayName: 'x'.repeat(4_000_000) });
      expect(huge.status).toBe(413);
    });

    it('SR-03 a risk note with a phone number is refused, so it never reaches the audit log', async () => {
      const c = ((await h.http().post('/customers').set(bearer(owner)).send({ displayName: 'Chị Lan' })).body as { id: string }).id;
      const r = await h.http().post(`/customers/${c}/risk-events`).set(bearer(owner)).send({ reason: 'gọi 0912345678 không nghe' });
      expect(r.body.code).toBe('CONTACT_DATA_IN_NOTE');
      const audit = await admin.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND data::text LIKE '%0912345678%'", [world.a.id]);
      expect(audit.rows[0].n).toBe(0);
    });

    it('SR-04 responses carry the hardening headers and never the framework banner', async () => {
      const r = await h.http().get('/subscription').set(bearer(owner));
      expect(r.status).toBe(200);
      expect(r.headers['x-powered-by']).toBeUndefined();
      expect(r.headers['x-content-type-options']).toBe('nosniff');
      expect(r.headers['referrer-policy']).toBe('no-referrer');
      expect(r.headers['cache-control']).toBe('no-store');
    });
  });
});
