/**
 * Local PostgreSQL for machines without Docker. Persists data in <repo>/.local/pgdata and listens on
 * the port from DATABASE_ADMIN_URL (default 54329). Stop with Ctrl+C.
 */
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import pg from 'pg';
import { startEmbeddedPostgres } from '../embedded.ts';

const repoRoot = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../../..');
const url = new URL(process.env.DATABASE_ADMIN_URL ?? 'postgres://postgres:postgres@localhost:54329/lsc_dev');
const dbName = url.pathname.replace(/^\//, '') || 'lsc_dev';

const handle = await startEmbeddedPostgres({
  dataDir: path.join(repoRoot, '.local', 'pgdata'),
  port: Number(url.port || 54329),
  password: decodeURIComponent(url.password || 'postgres'),
  persistent: true,
});

const client = new pg.Client({ connectionString: handle.adminUrl('postgres') });
await client.connect();
const exists = await client.query('SELECT 1 FROM pg_database WHERE datname = $1', [dbName]);
if (exists.rowCount === 0) await handle.createDatabase(dbName);
await client.end();

console.log(`PostgreSQL running on 127.0.0.1:${handle.port}, database "${dbName}". Ctrl+C to stop.`);
const shutdown = async () => {
  await handle.stop();
  process.exit(0);
};
process.on('SIGINT', shutdown);
process.on('SIGTERM', shutdown);
