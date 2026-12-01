/** Prints the target of a migration run and what it would apply. Read-only: applies nothing. */
import { migrationStatus } from '../status.ts';

const adminUrl = process.env.DATABASE_ADMIN_URL;
if (!adminUrl) {
  console.error('DATABASE_ADMIN_URL must be set (see .env.example).');
  process.exit(1);
}

try {
  const { target, applied, pending, unknown } = await migrationStatus(adminUrl);
  console.log(`host: ${target.host}`);
  console.log(`port: ${target.port}`);
  console.log(`database: ${target.database}`);
  console.log(`user: ${target.user}`);
  console.log(`server version: ${target.serverVersion}`);
  console.log(`applied: ${applied.length}${applied.length ? ` (latest ${applied.at(-1)})` : ''}`);
  console.log(`pending: ${pending.length}`);
  for (const name of pending) console.log(`  ${name}`);
  if (unknown.length) {
    console.log(`recorded but not in this working tree: ${unknown.length}`);
    for (const name of unknown) console.log(`  ${name}`);
  }
  console.log('Nothing was changed.');
} catch (err) {
  // Only the message: an error object can carry the connection string, password included.
  console.error(`migration status failed: ${(err as Error).message}`);
  process.exit(1);
}
