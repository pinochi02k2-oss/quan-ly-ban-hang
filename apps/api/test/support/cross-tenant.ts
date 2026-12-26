import { randomUUID } from 'node:crypto';
import { RequestMethod, type INestApplication } from '@nestjs/common';
import { METHOD_METADATA, PATH_METADATA } from '@nestjs/common/constants';
import { DiscoveryService, MetadataScanner } from '@nestjs/core';
import type pg from 'pg';
import { TENANT_SCOPE, type TenantScopeMeta } from '../../src/shared/interface/decorators';
import { bearer, type Harness } from './harness';
import type { World } from './world';

export interface RouteInfo {
  method: string;
  path: string;
  scope?: TenantScopeMeta;
}

/**
 * The probe calls every route as a fully privileged tenant A user, but no ordinary role holds `batches.submit_file_b` (O-24),
 * `orders.confirm` or `orders.change_request.approve` (X-1): only the dedicated roles `carrier_file_submitter`, `order_confirmer`
 * and `order_change_approver` do. This fixture gives tenant A's owner a base role and those three, granted (as 0042 requires) by
 * another owner of the shop: tenant A's admin, made an owner here. Call it before the owner logs in.
 */
export async function grantProbeDedicatedRoles(admin: pg.Pool, world: World): Promise<void> {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query("SELECT set_config('app.user_id', $1, true)", [world.a.admin.id]);
    const role = async (code: string) => (await c.query<{ id: string }>('SELECT id FROM roles WHERE tenant_id = $1 AND code = $2', [world.a.id, code])).rows[0]!.id;
    const add = (membershipId: string, roleId: string, grantedBy: string | null) =>
      c.query('INSERT INTO tenant_member_roles (tenant_id, membership_id, role_id, granted_by) VALUES ($1, $2, $3, $4) ON CONFLICT DO NOTHING', [world.a.id, membershipId, roleId, grantedBy]);
    await add(world.a.admin.membershipId, await role('shop_owner'), null);
    await add(world.a.owner.membershipId, await role('shop_manager'), null);
    for (const code of ['carrier_file_submitter', 'order_confirmer', 'order_change_approver']) await add(world.a.owner.membershipId, await role(code), world.a.admin.id);
    await c.query('COMMIT');
  } catch (e) {
    await c.query('ROLLBACK');
    throw e;
  } finally {
    c.release();
  }
}

/** Reads the live route table from Nest metadata, so new endpoints are covered automatically. */
export function listRoutes(app: INestApplication): RouteInfo[] {
  const discovery = app.get(DiscoveryService);
  const scanner = new MetadataScanner();
  const routes: RouteInfo[] = [];
  for (const wrapper of discovery.getControllers()) {
    const { metatype, instance } = wrapper;
    if (!metatype || !instance) continue;
    const base = Reflect.getMetadata(PATH_METADATA, metatype) as string | string[] | undefined;
    const proto = Object.getPrototypeOf(instance);
    for (const name of scanner.getAllMethodNames(proto)) {
      const handler = proto[name];
      const sub = Reflect.getMetadata(PATH_METADATA, handler) as string | string[] | undefined;
      if (sub === undefined) continue;
      const method = RequestMethod[Reflect.getMetadata(METHOD_METADATA, handler) as RequestMethod];
      const segments = [base, sub].flat().filter((s): s is string => !!s && s !== '/').map((s) => s.replace(/^\/+|\/+$/g, ''));
      routes.push({
        method,
        path: `/${segments.join('/')}`,
        scope: Reflect.getMetadata(TENANT_SCOPE, handler) ?? Reflect.getMetadata(TENANT_SCOPE, metatype),
      });
    }
  }
  return routes;
}

function call(h: Harness, method: string, path: string, token: string, body?: unknown, headers: Record<string, string> = {}) {
  const agent = h.http();
  const req =
    method === 'GET' ? agent.get(path)
    : method === 'POST' ? agent.post(path)
    : method === 'PUT' ? agent.put(path)
    : method === 'PATCH' ? agent.patch(path)
    : method === 'DELETE' ? agent.delete(path)
    : null;
  if (!req) throw new Error(`unsupported method ${method}`);
  const authed = req.set(bearer(token)).set(headers);
  return body === undefined ? authed : authed.send(body as object);
}

/**
 * Calls every route as a fully privileged tenant A user and reports any way tenant B data is
 * reachable, leaked, or modified. Returns a list of violations (empty = isolated).
 */
export async function crossTenantViolations(h: Harness, world: World, tokenA: string, admin: pg.Pool): Promise<string[]> {
  const violations: string[] = [];
  const bAuditCount = async () =>
    (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1', [world.b.id])).rows[0]!.n;
  const leaked = (text: string) => world.bIdentifiers.filter((id) => text.toLowerCase().includes(id.toLowerCase()));

  for (const r of listRoutes(h.app)) {
    const label = `${r.method} ${r.path}`;
    const scope = r.scope;
    if (!scope) {
      violations.push(`${label}: no tenant scope declared (@Public/@SelfScoped/@TenantCollection/@TenantResource)`);
      continue;
    }
    if (scope.kind === 'public') continue;

    if (scope.kind === 'resource') {
      if (!r.path.includes(':id')) {
        violations.push(`${label}: @TenantResource route has no :id parameter`);
        continue;
      }
      for (const foreignId of world.bEntities[scope.entity]) {
        const before = await bAuditCount();
        const res = await call(h, r.method, // Other path parameters (a child resource of the foreign order) get random UUIDs: the parent order is checked first, so 404 is still required.
        r.path.replace(':id', foreignId).replace(/:[A-Za-z]+/g, () => randomUUID()), tokenA, scope.exampleBody, scope.exampleHeaders);
        if (res.status !== 404) violations.push(`${label}: tenant B ${scope.entity} ${foreignId} returned ${res.status}, expected 404`);
        const leaks = leaked(res.text);
        if (leaks.length) violations.push(`${label}: response leaked tenant B identifiers ${leaks.join(', ')}`);
        if ((await bAuditCount()) !== before) violations.push(`${label}: request changed tenant B state`);
      }
      continue;
    }

    if (r.method !== 'GET') {
      // Mutating self/collection routes act only on the caller's own identity or create new rows in
      // the caller's tenant; they need a dedicated test rather than a generic probe.
      if (scope.kind === 'collection') violations.push(`${label}: non-GET collection route needs a dedicated cross-tenant test`);
      continue;
    }
    const res = await call(h, r.method, r.path, tokenA);
    if (res.status >= 500) violations.push(`${label}: returned ${res.status}`);
    const leaks = leaked(res.text);
    if (leaks.length) violations.push(`${label}: response leaked tenant B identifiers ${leaks.join(', ')}`);
  }
  return violations;
}
