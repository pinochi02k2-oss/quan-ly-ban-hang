/**
 * Verifies the audit hash chain of one tenant (--tenant <slug>) or all tenants, and compares it with the
 * anchors in the write-once store (ADR-015): a consistent rewrite or a cut tail passes the chain check alone.
 * Exit code 0 = all chains intact, 2 = at least one chain broken or contradicting its anchors.
 */
import { Client } from 'pg';
import { compareAnchors } from '../modules/audit/domain/anchors';
import { SimulatedWormStore } from '../modules/audit/infrastructure/simulated-worm-store';

async function main() {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) throw new Error('DATABASE_ADMIN_URL is not set');
  const idx = process.argv.indexOf('--tenant');
  const slug = idx >= 0 ? process.argv[idx + 1] : undefined;
  // Same default as the application configuration (config.ts).
  const storeSetting = process.env.AUDIT_ANCHOR_STORE ?? (process.env.NODE_ENV === 'production' ? 'disabled' : 'simulated');
  const store = storeSetting === 'disabled' ? null : new SimulatedWormStore(process.env.AUDIT_ANCHOR_DIR ?? '.local/audit-anchors');
  const client = new Client({ connectionString: adminUrl });
  await client.connect();
  try {
    const { rows } = await client.query<{
      id: string;
      slug: string;
      ok: boolean;
      events_checked: string;
      first_bad_seq: string | null;
      reason: string | null;
      head_hash: string | null;
    }>(
      `SELECT t.id, t.slug, v.* FROM tenants t CROSS JOIN LATERAL audit_verify_chain(t.id) v
        WHERE $1::text IS NULL OR t.slug = $1 ORDER BY t.slug`,
      [slug ?? null],
    );
    if (rows.length === 0) throw new Error(slug ? `tenant ${slug} not found` : 'no tenants');
    let broken = 0;
    for (const r of rows) {
      if (!r.ok) {
        broken++;
        console.log(`BROKEN  ${r.slug}: ${r.reason} at seq ${r.first_bad_seq}`);
        continue;
      }
      let anchorNote = 'anchors disabled';
      if (store) {
        const anchors = await store.list(r.id);
        const hashes = await client.query<{ seq: number; hash: string }>('SELECT seq::int AS seq, hash FROM audit_logs WHERE tenant_id = $1 AND seq = ANY($2::bigint[])', [
          r.id,
          anchors.map((a) => a.seq),
        ]);
        const check = compareAnchors(anchors, new Map(hashes.rows.map((h) => [h.seq, h.hash])));
        if (!check.ok) {
          broken++;
          console.log(`BROKEN  ${r.slug}: ${check.reason} at seq ${check.firstBadSeq} (chain recomputes, but contradicts its anchor)`);
          continue;
        }
        anchorNote = `${check.checked} anchors match (latest seq ${check.latestAnchoredSeq ?? '-'})`;
      }
      console.log(`OK      ${r.slug}: ${r.events_checked} events, head ${r.head_hash}, ${anchorNote}`);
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
