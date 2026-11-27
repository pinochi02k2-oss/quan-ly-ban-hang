/**
 * Applies every migration to a brand-new throwaway PostgreSQL and checks a few invariants.
 * Runs without Docker and without vitest — use before pushing migration changes.
 */
import { mkdtemp } from 'node:fs/promises';
import os from 'node:os';
import path from 'node:path';
import pg from 'pg';
import { startEmbeddedPostgres } from '../embedded.ts';
import { migrate } from '../migrate.ts';
import { loadAdminUnits } from '../admin-units.ts';

const dataDir = await mkdtemp(path.join(os.tmpdir(), 'lsc-verify-'));
const server = await startEmbeddedPostgres({ dataDir });
try {
  await server.createDatabase('verify');
  const url = server.adminUrl('verify');
  const applied = await migrate(url, { appPassword: 'verify-app-password-123' });
  const units = await loadAdminUnits(url);
  const again = await loadAdminUnits(url); // idempotent
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const counted = await c.query<{ p: number; w: number }>("SELECT (SELECT count(*)::int FROM admin_provinces) AS p, (SELECT count(*)::int FROM admin_wards) AS w");
  const stale = await c.query(
    `SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc ~ '\m(memberships|membership_roles|audit_events|outbox)\M'`,
  );
  const roles = await c.query('SELECT code FROM system_role_templates ORDER BY code');
  await c.end();
  console.log(`OK: ${applied.length} migrations applied to a fresh database`);
  console.log(`system roles: ${roles.rows.map((r) => r.code).join(', ')}`);
  console.log(`admin units ${units.version}: loaded ${units.provinces} provinces / ${units.wards} wards; second load no-op: ${!again.loaded}; rows ${counted.rows[0]?.p} / ${counted.rows[0]?.w}`);
  if (stale.rowCount) throw new Error(`functions referencing pre-rename tables: ${stale.rows.map((r) => r.proname).join(', ')}`);
} finally {
  await server.stop();
}
