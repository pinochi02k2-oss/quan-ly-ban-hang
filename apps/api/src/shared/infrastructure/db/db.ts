import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { Pool, type PoolClient, type QueryResult, type QueryResultRow } from 'pg';
import { APP_CONFIG, type AppConfig } from '../../../config';
import { currentTrace } from '../../application/trace-context';
import { markOutcomeUnknown, TransactionRunner, type TenantScope, type Tx } from '../../application/transaction';

type WriteLast<T> = (tx: Tx, items: readonly T[]) => Promise<void>;

/**
 * One transaction, from BEGIN to its end. It is not the connection: that goes back to the pool and serves other transactions, so
 * whatever comes after the end is refused instead of ending up in somebody else's transaction, or in none.
 */
class Transaction {
  private state: 'open' | 'ending' | 'over' = 'open';
  private readonly last = new Map<WriteLast<never>, unknown[]>();

  constructor(private readonly client: PoolClient) {}

  query<R extends QueryResultRow>(text: string, params?: unknown[]): Promise<QueryResult<R>> {
    if (this.state === 'over') return Promise.reject(new Error('the transaction has ended'));
    return this.client.query<R>(text, params);
  }

  keep<T>(write: WriteLast<T>, item: T): void {
    if (this.state !== 'open') throw new Error('the transaction has ended');
    const items = this.last.get(write);
    if (items) items.push(item);
    else this.last.set(write, [item]);
  }

  /** Writes what was kept. From now on nothing can be added to it. */
  async writeKept(): Promise<void> {
    this.state = 'ending';
    for (const [write, items] of this.last) await write(asTx(this), items as never[]);
  }

  end(): void {
    this.state = 'over';
  }
}

const asTx = (t: Transaction): Tx => t as unknown as Tx;

/** Unwraps the opaque transaction handle. Infrastructure only. */
export function pgClient(tx: Tx): Pick<Transaction, 'query'> {
  return tx as unknown as Transaction;
}

/**
 * Keeps `item` until just before the commit; then `write` gets everything that was kept for it, in the order of the calls (ADR-023,
 * LO-1). It throws when `tx` is no open transaction of `Db`: an item must never get lost without a word.
 */
export function writeLast<T>(tx: Tx, write: WriteLast<T>, item: T): void {
  const t: unknown = tx;
  if (!(t instanceof Transaction)) throw new Error('only a transaction of Db can keep something for its end');
  t.keep(write, item);
}

/** Connections of the API and of every command. The worker has a setting of its own (ADR-022 WO-3 point 3). */
export const API_POOL_MAX = 10;
/** The pool size when it is not `API_POOL_MAX`. */
export const DATABASE_POOL_MAX = Symbol('DATABASE_POOL_MAX');

/**
 * The only way the application reaches PostgreSQL. Each unit of work is a transaction;
 * inTenant() sets the RLS context with transaction-local settings, so a pooled connection
 * never leaks one request's tenant into another. The trace id travels the same way (ADR-022 WO-2); empty means none.
 */
@Injectable()
export class Db extends TransactionRunner implements OnModuleDestroy {
  readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig, @Optional() @Inject(DATABASE_POOL_MAX) poolMax: number = API_POOL_MAX) {
    super();
    this.pool = new Pool({ connectionString: config.DATABASE_URL, max: poolMax });
    // FAIL-02: an idle connection the server drops (restart, failover, admin termination) emits 'error' on the
    // pool. Unhandled, that event crashes the process; handled, pg discards the client and opens a new one.
    this.pool.on('error', (err) => {
      process.emitWarning(`PostgreSQL idle client error: ${err.message}`, { code: 'LSC_DB_IDLE_CLIENT' });
    });
  }

  private keyLoader?: (tenantId: string) => Promise<void>;

  /** ADR-014: the key ring loads the tenant's data keys before each tenant transaction (cached). */
  setTenantKeyLoader(loader: (tenantId: string) => Promise<void>): void {
    this.keyLoader = loader;
  }

  async inTenant<T>(scope: TenantScope, fn: (tx: Tx) => Promise<T>): Promise<T> {
    if (!scope.tenantId) throw new Error('inTenant requires a tenantId');
    if (this.keyLoader) await this.keyLoader(scope.tenantId);
    return this.inTenantRaw(scope, fn);
  }

  override inTenantWithoutKeys<T>(scope: TenantScope, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.inTenantRaw(scope, fn);
  }

  /** A tenant transaction without loading keys (the key ring's own reads and writes). */
  inTenantRaw<T>(scope: TenantScope, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction(fn, async (client) => {
      const trace = currentTrace();
      await client.query(
        "SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true), set_config('app.trace_id', $3, true), set_config('app.trace_event_id', $4, true)",
        [scope.tenantId, scope.userId ?? '', trace?.traceId ?? '', trace?.eventId ?? ''],
      );
    });
  }

  withoutTenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction(fn);
  }

  private async transaction<T>(fn: (tx: Tx) => Promise<T>, init?: (client: PoolClient) => Promise<void>): Promise<T> {
    const client = await this.pool.connect();
    let broken: Error | undefined;
    // FAIL-01: while checked out, a client whose connection dies emits 'error' (the pool only listens to idle
    // clients). Unhandled, that crashes the process; here it marks the client broken, the pending query fails
    // and the transaction is retried by its caller (the outbox redelivers).
    const onError = (e: Error) => {
      broken = e;
    };
    client.on('error', onError);
    let committing = false;
    const tx = new Transaction(client);
    try {
      await client.query('BEGIN');
      if (init) await init(client);
      const result = await fn(asTx(tx));
      await tx.writeKept();
      tx.end();
      committing = true;
      await client.query('COMMIT');
      return result;
    } catch (err) {
      tx.end();
      // A failed ROLLBACK means the connection itself is gone: it must not go back into the pool (FAIL-01).
      await client.query('ROLLBACK').catch((e: unknown) => {
        broken = e instanceof Error ? e : new Error(String(e));
      });
      if (committing && broken) markOutcomeUnknown(err);
      throw err;
    } finally {
      client.removeListener('error', onError);
      client.release(broken);
    }
  }

  private ended = false;

  /** Idempotent: Nest may call it from both app.close() and the shutdown hooks. */
  async onModuleDestroy(): Promise<void> {
    if (this.ended) return;
    this.ended = true;
    await this.pool.end();
  }
}
