import { randomUUID } from 'node:crypto';
import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { AuthContext } from '../src/shared/domain/auth-context';
import { Auth, TenantCollection } from '../src/shared/interface/decorators';
import { Idempotent } from '../src/shared/interface/idempotency.interceptor';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

const calls: { tenantId: string; body: unknown }[] = [];
let failNext = false;

/** Test-only route standing in for a future "create" endpoint (orders, payments, batches). */
@Controller('idem-test')
class IdemTestController {
  @Post('things')
  @Idempotent()
  @TenantCollection()
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    if (failNext) {
      failNext = false;
      throw new Error('simulated failure');
    }
    calls.push({ tenantId: auth.tenantId, body });
    return { n: calls.length, id: randomUUID() };
  }

  @Post('ok')
  @HttpCode(200)
  @Idempotent()
  @TenantCollection()
  ok() {
    return { ok: true };
  }
}

describe('Idempotency-Key (API_SPECIFICATION §1)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let tokenA: string;
  let tokenB: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'idem');
    h = await createHarness({ controllers: [IdemTestController] });
    tokenA = (await login(h, world.a.staff, world.a.slug)).accessToken;
    tokenB = (await login(h, world.b.staff, world.b.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const post = (token: string, key: string | undefined, body: object) => {
    const r = h.http().post('/idem-test/things').set(bearer(token));
    return (key ? r.set('Idempotency-Key', key) : r).send(body);
  };

  it('IDEM-01 the header is required and validated', async () => {
    expect((await post(tokenA, undefined, { a: 1 })).body.code).toBe('IDEMPOTENCY_KEY_REQUIRED');
    expect((await post(tokenA, 'bad key!', { a: 1 })).body.code).toBe('IDEMPOTENCY_KEY_INVALID');
  });

  it('IDEM-02 the same key and body replays the first response without re-executing', async () => {
    const key = `k-${randomUUID()}`;
    const before = calls.length;
    const first = await post(tokenA, key, { item: 'A12', qty: 2 });
    const second = await post(tokenA, key, { qty: 2, item: 'A12' }); // same body, different key order
    expect(first.status).toBe(201);
    expect(second.status).toBe(201);
    expect(second.body).toEqual(first.body);
    expect(second.headers['idempotent-replayed']).toBe('true');
    expect(calls.length - before).toBe(1);
  });

  it('IDEM-03 the same key with a different body is a conflict', async () => {
    const key = `k-${randomUUID()}`;
    await post(tokenA, key, { qty: 1 });
    const r = await post(tokenA, key, { qty: 2 });
    expect(r.status).toBe(409);
    expect(r.body.code).toBe('IDEMPOTENCY_CONFLICT');
  });

  it('IDEM-04 a failed request releases the key so the client can retry', async () => {
    const key = `k-${randomUUID()}`;
    failNext = true;
    expect((await post(tokenA, key, { x: 1 })).status).toBe(500);
    const retry = await post(tokenA, key, { x: 1 });
    expect(retry.status).toBe(201);
    expect(retry.headers['idempotent-replayed']).toBeUndefined();
  });

  it('IDEM-05 keys are tenant-scoped', async () => {
    const key = `k-${randomUUID()}`;
    const a = await post(tokenA, key, { x: 1 });
    const b = await post(tokenB, key, { x: 1 });
    expect(b.status).toBe(201);
    expect(b.headers['idempotent-replayed']).toBeUndefined();
    expect(b.body.id).not.toBe(a.body.id);
    const rows = await admin.query('SELECT tenant_id FROM idempotency_keys WHERE key = $1 ORDER BY tenant_id', [key]);
    expect(rows.rows.map((r: { tenant_id: string }) => r.tenant_id).sort()).toEqual([world.a.id, world.b.id].sort());
  });

  it('IDEM-06 concurrent requests with one key execute exactly once', async () => {
    const key = `k-${randomUUID()}`;
    const before = calls.length;
    const results = await Promise.all(Array.from({ length: 8 }, () => post(tokenA, key, { burst: true })));
    expect(calls.length - before).toBe(1);
    for (const r of results) expect([201, 409]).toContain(r.status);
    for (const r of results.filter((x) => x.status === 409)) expect(r.body.code).toBe('IDEMPOTENCY_IN_PROGRESS');
  });

  it('IDEM-07 replays keep the route status code', async () => {
    const key = `k-${randomUUID()}`;
    const first = await h.http().post('/idem-test/ok').set(bearer(tokenA)).set('Idempotency-Key', key).send({});
    const again = await h.http().post('/idem-test/ok').set(bearer(tokenA)).set('Idempotency-Key', key).send({});
    expect([first.status, again.status]).toEqual([200, 200]);
  });

  it('IDEM-11 a new key removes expired keys of its own shop only; an expired key can be used again; parallel calls do not fail', async () => {
    const add = async (tenantId: string, expiry: string) => {
      const key = `old-${randomUUID()}`;
      await admin.query(
        `INSERT INTO idempotency_keys (tenant_id, scope, key, request_hash, status, response_status, response_body, completed_at, expires_at)
         VALUES ($1, 'POST /api/v1/idem-test/things', $2, 'h', 'completed', 201, '{}'::jsonb, now(), now() + $3::interval)`,
        [tenantId, key, expiry],
      );
      return key;
    };
    const left = async (keys: string[]) => (await admin.query<{ key: string }>('SELECT key FROM idempotency_keys WHERE key = ANY($1)', [keys])).rows.map((r) => r.key).sort();
    const reused = await add(world.a.id, '-1 minute');
    const again = await post(tokenA, reused, { x: 1 }); // control: works before the fix too
    expect(again.status).toBe(201);
    expect(again.headers['idempotent-replayed']).toBeUndefined();

    const expired = await Promise.all(Array.from({ length: 5 }, () => add(world.a.id, '-1 minute')));
    const kept = [await add(world.a.id, '1 hour'), await add(world.b.id, '-1 minute')];
    const results = await Promise.all(Array.from({ length: 8 }, () => post(tokenA, `k-${randomUUID()}`, { x: 2 })));
    for (const r of results) expect.soft(r.status, JSON.stringify(r.body)).toBe(201);
    expect(await left([...expired, ...kept])).toEqual([...kept].sort());
  });
});
