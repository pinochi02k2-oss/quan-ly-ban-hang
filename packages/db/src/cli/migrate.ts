import { migrate } from '../migrate.ts';

const adminUrl = process.env.DATABASE_ADMIN_URL;
const appPassword = process.env.APP_DB_PASSWORD;
if (!adminUrl || !appPassword) {
  console.error('DATABASE_ADMIN_URL and APP_DB_PASSWORD must be set (see .env.example).');
  process.exit(1);
}

const applied = await migrate(adminUrl, { appPassword, log: (m) => console.log(m) });
console.log(applied.length ? `${applied.length} migration(s) applied.` : 'Database is up to date.');
