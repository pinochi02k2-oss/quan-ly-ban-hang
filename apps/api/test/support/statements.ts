import pg from 'pg';

/** One statement that the application sent: its text on one line, its parameters, the rows that came back, and how many it was about. */
export interface Statement {
  client: { processID: number };
  text: string;
  params: readonly unknown[];
  rows: readonly Record<string, unknown>[];
  count: number;
}

/**
 * Calls `after` for each statement of a connection of this process that has run, before its caller hears of it: while `after` waits,
 * the transaction stands still, and what it throws the caller gets. `failed` hears of a statement that PostgreSQL refused.
 * The result takes both away again. The short form `pool.query()` is left out: it is no transaction of the application.
 */
export function onStatements(after: (s: Statement) => void | Promise<void>, failed: (s: Omit<Statement, 'rows' | 'count'>, error: { code?: string; detail?: string }) => void = () => undefined): () => void {
  const driver = pg.Client.prototype as unknown as { query: (...args: unknown[]) => unknown };
  const original = driver.query;
  driver.query = function (this: Statement['client'], ...args: unknown[]) {
    const answer = original.apply(this, args) as Promise<pg.QueryResult<Record<string, unknown>>> | undefined;
    if (typeof args[0] !== 'string' || typeof answer?.then !== 'function') return answer;
    const statement = { client: this, text: args[0].trim().replace(/\s+/g, ' '), params: Array.isArray(args[1]) ? args[1] : [] };
    return answer.then(
      async (r) => {
        await after({ ...statement, rows: r.rows, count: r.rowCount ?? 0 });
        return r;
      },
      (e: { code?: string; detail?: string }) => {
        failed(statement, e);
        throw e;
      },
    );
  };
  return () => (driver.query = original);
}

/** The statements of every transaction that commits from now on, until `stop`. */
export function recordTransactions() {
  const committed: Statement[][] = [];
  const open = new Map<object, Statement[]>();
  const stop = onStatements((s) => {
    if (s.text === 'BEGIN') open.set(s.client, []);
    const statements = open.get(s.client);
    statements?.push(s);
    if (s.text !== 'COMMIT' && s.text !== 'ROLLBACK') return;
    open.delete(s.client);
    if (s.text === 'COMMIT' && statements) committed.push(statements);
  });
  return { committed, stop };
}
