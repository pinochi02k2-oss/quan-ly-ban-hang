import { Controller, Get, Inject, NotFoundException, Param } from '@nestjs/common';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { RequirePermission, TenantResource } from '../src/shared/interface/decorators';
import { crossTenantViolations, grantProbeDedicatedRoles, listRoutes } from './support/cross-tenant';
import { adminPool, createHarness, login, type Harness } from './support/harness';
import { createWorld, type World } from './support/world';

describe('cross-tenant isolation (generated from the live route table)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let ownerA: string;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'xt');
    await grantProbeDedicatedRoles(admin, world);
    h = await createHarness();
    ownerA = (await login(h, world.a.owner, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  it('discovers the application routes', () => {
    const routes = listRoutes(h.app).map((r) => `${r.method} ${r.path}`);
    expect(routes).toEqual(expect.arrayContaining(['GET /members/:id', 'PUT /members/:id/roles', 'GET /roles/:id', 'GET /audit-logs']));
  });

  it('no route exposes, leaks or modifies tenant B data for a tenant A owner', async () => {
    expect(await crossTenantViolations(h, world, ownerA, admin)).toEqual([]);
  });

  it('tenant A owner sees only tenant A members', async () => {
    const res = await h.http().get('/members').set({ Authorization: `Bearer ${ownerA}` });
    expect(res.status).toBe(200);
    const ids = res.body.items.map((m: { id: string }) => m.id).sort();
    expect(ids).toEqual([world.a.owner.membershipId, world.a.staff.membershipId, world.a.admin.membershipId].sort());
  });
});

// ---------------------------------------------------------------- negative control
const BUGGY_POOL = Symbol('BUGGY_POOL');

/** Simulates two classic mistakes: bypassing RLS with a privileged connection, and an undeclared route. */
@Controller('buggy')
class BuggyController {
  constructor(@Inject(BUGGY_POOL) private readonly pool: pg.Pool) {}

  @Get('members/:id')
  @TenantResource('membership')
  @RequirePermission('members.read')
  async get(@Param('id') id: string) {
    const { rows } = await this.pool.query('SELECT id, tenant_id FROM tenant_members WHERE id = $1', [id]);
    if (!rows[0]) throw new NotFoundException();
    return rows[0];
  }

  @Get('undeclared')
  undeclared() {
    return { ok: true };
  }
}

describe('cross-tenant suite negative control', () => {
  let admin: pg.Pool;
  let buggyPool: pg.Pool;
  let h: Harness;
  let world: World;

  beforeAll(async () => {
    admin = adminPool();
    buggyPool = adminPool();
    world = await createWorld(admin, 'neg');
    await grantProbeDedicatedRoles(admin, world);
    h = await createHarness({ controllers: [BuggyController], providers: [{ provide: BUGGY_POOL, useValue: buggyPool }] });
  });
  afterAll(async () => {
    await h?.close();
    await buggyPool?.end();
    await admin?.end();
  });

  it('detects a deliberately injected tenant-bypass bug and an undeclared route', async () => {
    const token = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const violations = await crossTenantViolations(h, world, token, admin);
    expect(violations.some((v) => v.startsWith('GET /buggy/members/:id: tenant B membership') && v.includes('returned 200'))).toBe(true);
    expect(violations.some((v) => v.startsWith('GET /buggy/members/:id: response leaked'))).toBe(true);
    expect(violations.some((v) => v.startsWith('GET /buggy/undeclared: no tenant scope declared'))).toBe(true);
    // ...and nothing else: the real application routes stay clean.
    expect(violations.every((v) => v.startsWith('GET /buggy/'))).toBe(true);
  });
});
