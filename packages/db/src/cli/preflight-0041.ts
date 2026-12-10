/**
 * `npm run db:preflight-0041`: the read-only preflight of migration 0041 (ADR-016 R-14). Prints each check and its
 * count; changes nothing. Exit 0 when no blocking check found a row, 1 when one did or the check could not run.
 *
 * Founder decision 2026-12-10 (11.B.1 Q1): run it only against disposable databases for now. It reads
 * DATABASE_ADMIN_URL, which on a development machine names lsc_dev: point it at a disposable database first.
 */
import { preflight0041 } from '../preflight-0041.ts';

async function main(): Promise<number> {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) {
    console.error('DATABASE_ADMIN_URL must be set (see .env.example).');
    return 1;
  }
  try {
    const result = await preflight0041(adminUrl);
    for (const c of result.checks) console.log(`${c.id} ${c.blocking ? 'blocking' : 'listed  '} ${String(c.count).padStart(6)}  ${c.description}`);
    console.log(result.passes ? 'Preflight of 0041 passes: no blocking check found a row.' : 'Preflight of 0041 FAILS: migration 0041 would roll back.');
    console.log('Nothing was changed.');
    return result.passes ? 0 : 1;
  } catch (err) {
    // Only the message: an error object can carry the connection string, password included.
    console.error(`preflight of 0041 failed to run: ${(err as Error).message}`);
    return 1;
  }
}

process.exitCode = await main();
