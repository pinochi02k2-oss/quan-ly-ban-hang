import { parseArgs } from 'node:util';
import pg from 'pg';
import { COMMAND_TOPICS, insertScheduledEvents, isCommandTopic, type CommandTopic } from '../modules/worker-operations/infrastructure/job-schedules';
import { failureText, Refusal } from './failure-text';

const USAGE = `usage: job-schedules --topic <${COMMAND_TOPICS.join(' | ')}> [--tenant <slug>]`;

/** Null for anything but exactly one known topic and at most one slug: a slip in `--tenant` must never mean every shop. */
function parse(argv: readonly string[]): { topic: CommandTopic; slug: string | null } | null {
  let values: { topic?: string[]; tenant?: string[] };
  try {
    ({ values } = parseArgs({ args: [...argv], options: { topic: { type: 'string', multiple: true }, tenant: { type: 'string', multiple: true } }, strict: true, allowPositionals: false }));
  } catch {
    return null;
  }
  const [topic, ...otherTopics] = values.topic ?? [];
  const [slug = null, ...otherSlugs] = values.tenant ?? [];
  if (topic === undefined || !isCommandTopic(topic) || slug === '' || otherTopics.length > 0 || otherSlugs.length > 0) return null;
  return { topic, slug };
}

/**
 * The command `job-schedules`: inserts the events of one topic and returns the exit code (0 done, also with 0 events; 1 refused
 * or failed; 2 wrong usage). It prints counts only, never a shop's id, name or slug (STEP_11H3_PLAN §5).
 */
export async function scheduleEvents(argv: readonly string[], adminUrl: string | undefined, out: { log: (line: string) => void; error: (line: string) => void }): Promise<number> {
  const args = parse(argv);
  if (!args) {
    out.error(USAGE);
    return 2;
  }
  try {
    if (!adminUrl) throw new Refusal('DATABASE_ADMIN_URL is required to read the shops');
    const client = new pg.Client({ connectionString: adminUrl, connectionTimeoutMillis: 10_000, lock_timeout: 10_000, statement_timeout: 60_000 });
    client.on('error', () => undefined); // a lost connection also fails the query, which reports it
    await client.connect();
    let counts: { shops: number; inserted: number };
    try {
      counts = await insertScheduledEvents(client, args.topic, args.slug);
    } finally {
      await client.end().catch(() => undefined);
    }
    if (args.slug !== null && counts.shops === 0) throw new Refusal('the tenant given by --tenant was not found, is suspended or is not a shop');
    out.log(JSON.stringify({ topic: args.topic, shops: counts.shops, inserted: counts.inserted }));
    return 0;
  } catch (err) {
    out.error(failureText(err));
    return 1;
  }
}
