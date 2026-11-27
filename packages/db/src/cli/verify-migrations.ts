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

const dataDir = await mkdtemp(path.join(os.tmpdir(), 'lsc-verify-'));
const server = await startEmbeddedPostgres({ dataDir });
try {
  await server.createDatabase('verify');
  const url = server.adminUrl('verify');
  const applied = await migrate(url, { appPassword: 'verify-app-password-123' });
  const c = new pg.Client({ connectionString: url });
  await c.connect();
  const stale = await c.query(
    `SELECT proname FROM pg_proc WHERE pronamespace = 'public'::regnamespace AND prosrc ~ '\m(memberships|membership_roles|audit_events|outbox)\M'`,
  );
  const roles = await c.query('SELECT code FROM system_role_templates ORDER BY code');
  await c.end();
  console.log(`OK: ${applied.length} migrations applied to a fresh database`);
  console.log(`system roles: ${roles.rows.map((r) => r.code).join(', ')}`);
  if (stale.rowCount) throw new Error(`functions referencing pre-rename tables: ${stale.rows.map((r) => r.proname).join(', ')}`);
} finally {
  await server.stop();
}
