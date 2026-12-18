/**
 * `npm run db:preflight-o08`: the read-only preflight of the O-08 rule (ADR-016 amendment of 2026-12-17, C-4). Prints each
 * check and its count; changes nothing. Exit 0 when no blocking check found a row, 1 when one did or the check could not run.
 *
 * It reads DATABASE_ADMIN_URL, which on a development machine names lsc_dev: point it at the database you mean to check.
 * Running it is the founder's or the operator's step before a database with real data is used; agents do not run it.
 */
import { preflightO08 } from '../preflight-o08.ts';

async function main(): Promise<number> {
  const adminUrl = process.env.DATABASE_ADMIN_URL;
  if (!adminUrl) {
    console.error('DATABASE_ADMIN_URL must be set (see .env.example).');
    return 1;
  }
  try {
    const result = await preflightO08(adminUrl);
    for (const c of result.checks) console.log(`${c.id} ${c.blocking ? 'blocking' : 'listed  '} ${String(c.count).padStart(6)}  ${c.description}`);
    console.log(result.passes ? 'Preflight of O-08 passes: no blocking check found a row.' : 'Preflight of O-08 FAILS: check each counted row with the carrier before the O-08 rule meets it.');
    console.log('Nothing was changed.');
    return result.passes ? 0 : 1;
  } catch (err) {
    // Only the message: an error object can carry the connection string, password included.
    console.error(`preflight of O-08 failed to run: ${(err as Error).message}`);
    return 1;
  }
}

process.exitCode = await main();
