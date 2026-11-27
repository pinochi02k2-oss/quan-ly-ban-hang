/**
 * Verifies the audit hash chain of one tenant (--tenant <slug>) or all tenants.
 * Exit code 0 = all chains intact, 2 = at least one chain broken.
 */
import { Client } from 'pg';

async function main() {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error('DATABASE_ADMIN_URL is not set');
  const idx = process.argv.indexOf('--tenant');
  const slug = idx >= 0 ? process.argv[idx + 1] : undefined;
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{ slug: string; ok: boolean; events_checked: string; first_bad_seq: string | null; reason: string | null; head_hash: string | null }>(
      `SELECT t.slug, v.* FROM tenants t CROSS JOIN LATERAL audit_verify_chain(t.id) v
        WHERE $1::text IS NULL OR t.slug = $1 ORDER BY t.slug`,
      [slug ?? null],
    );
    if (rows.length === 0) throw new Error(slug ? `tenant ${slug} not found` : 'no tenants');
    let broken = 0;
    for (const r of rows) {
      if (r.ok) console.log(`OK      ${r.slug}: ${r.events_checked} events, head ${r.head_hash}`);
      else {
        broken++;
        console.log(`BROKEN  ${r.slug}: ${r.reason} at seq ${r.first_bad_seq}`);
      }
    }
    process.exitCode = broken ? 2 : 0;
  } finally {
    await client.end();
  }
}

main().catch((err: unknown) => {
  console.error(err instanceof Error ? err.message : String(err));
  process.exit(1);
});
