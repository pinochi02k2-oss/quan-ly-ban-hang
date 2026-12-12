/**
 * Development seed: two tenants and one user per system role. Passwords are generated and written
 * to <repo>/.seed-credentials.local.json (git-ignored) — never printed or committed.
 */
import { randomBytes, randomUUID } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import path from 'node:path';
import { Client } from 'pg';
import { addMember, createUser, provisionTenant } from '../modules/tenancy/infrastructure/provisioning';

const TENANTS = [
  { slug: 'demo-a', name: 'Demo Shop A', staff: ['shop_admin', 'shop_manager', 'live_host_assistant', 'order_staff', 'customer_service', 'finance_reviewer', 'auditor'] },
  { slug: 'demo-b', name: 'Demo Shop B', staff: ['shop_manager', 'order_staff'] },
];

async function main() {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error('DATABASE_ADMIN_URL is not set');
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  const credentials: { tenant: string; role: string; email: string; password: string }[] = [];
  try {
    const existing = await client.query('SELECT 1 FROM tenants WHERE slug = ANY($1)', [TENANTS.map((t) => t.slug)]);
    if (existing.rowCount) throw new Error('Seed tenants already exist. Drop and re-create the dev database to re-seed.');
    await client.query('BEGIN');
    const runId = randomUUID();
    for (const t of TENANTS) {
      const mk = async (role: string) => {
        const email = `${role.replace(/_/g, '-')}@${t.slug}.example.test`;
        const password = randomBytes(12).toString('base64url');
        const userId = await createUser(client, { email, displayName: `${role} (${t.slug})`, password });
        credentials.push({ tenant: t.slug, role, email, password });
        return userId;
      };
      const tenantId = await provisionTenant(client, { slug: t.slug, name: t.name, ownerUserId: await mk('shop_owner') });
      for (const role of t.staff) await addMember(client, { tenantId, userId: await mk(role), roleCodes: [role], change: { principal: 'system:seed', reasonCode: 'SEED', source: `seed:${runId}` } });
    }
    await client.query('COMMIT');
  } catch (err) {
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    await client.end();
  }
  const file = process.env.SEED_CREDENTIALS_FILE ?? path.resolve(process.cwd(), '../../.seed-credentials.local.json');
  writeFileSync(file, JSON.stringify(credentials, null, 2));
  console.log(`Seeded ${TENANTS.length} tenants and ${credentials.length} users. Credentials written to ${file}`);
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
