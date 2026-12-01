/** Sets the lsc_app password to APP_DB_PASSWORD. Applies no migration. */
import pg from 'pg';
import { ensureAppRole } from '../migrate.ts';

const adminUrl = process.env.DATABASE_ADMIN_URL;
const appPassword = process.env.APP_DB_PASSWORD;
if (!adminUrl || !appPassword) {
  console.error('DATABASE_ADMIN_URL and APP_DB_PASSWORD must be set (see .env.example).');
  process.exit(1);
}

const client = new pg.Client({ connectionString: adminUrl });
await client.connect();
try {
  await ensureAppRole(client, appPassword, true);
} finally {
  await client.end();
}
console.log('lsc_app password set. Update DATABASE_URL to match and restart the API and the worker.');
