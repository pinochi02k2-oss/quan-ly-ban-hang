import pg from 'pg';
import { inject } from 'vitest';

const OBJECT_IN_USE = '55006';

/**
 * Drops a test database whose pools have been closed. `pool.end()` comes back before the connections are gone, and one that the server cuts
 * off at that moment is an uncaught error of the whole run. Without FORCE the server waits for them itself, up to five seconds; whatever is
 * still connected after that is terminated.
 */
export async function dropDatabase(name: string): Promise<void> {
  const client = new pg.Client({ connectionString: inject('adminUrl') });
  await client.connect();
  try {
    await client.query(`DROP DATABASE IF EXISTS ${name}`);
  } catch (err) {
    if ((err as { code?: string }).code !== OBJECT_IN_USE) throw err;
    await client.query(`DROP DATABASE IF EXISTS ${name} WITH (FORCE)`);
  } finally {
    await client.end();
  }
}
