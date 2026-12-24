import { Inject, Injectable, Optional, type OnModuleDestroy } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { APP_CONFIG, type AppConfig } from '../../../config';
import { currentTrace } from '../../application/trace-context';
import { markOutcomeUnknown, TransactionRunner, type TenantScope, type Tx } from '../../application/transaction';

/** Unwraps the opaque transaction handle. Infrastructure only. */
export function pgClient(tx: Tx): PoolClient {
  return tx as unknown as PoolClient;
}

/** Connections of the API and of every command. The worker has a setting of its own (ADR-022 WO-3 point 3). */
export const API_POOL_MAX = 10;
/** The pool size when it is not `API_POOL_MAX`. */
export const DATABASE_POOL_MAX = Symbol('DATABASE_POOL_MAX');

const asTx = (client: PoolClient): Tx => client as unknown as Tx;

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
    try {
      await client.query('BEGIN');
      if (init) await init(client);
      const result = await fn(asTx(client));
      committing = true;
      await client.query('COMMIT');
      return result;
    } catch (err) {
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
