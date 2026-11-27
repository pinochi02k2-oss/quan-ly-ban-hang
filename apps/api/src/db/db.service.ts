import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { Pool, type PoolClient } from 'pg';
import { APP_CONFIG, type AppConfig } from '../config';

export type Tx = PoolClient;

export interface TenantScope {
  tenantId: string;
  userId?: string | null;
}

/**
 * The only way application code talks to PostgreSQL. Every unit of work is a transaction;
 * withTenant() sets the RLS context with transaction-local settings, so a pooled connection can
 * never leak one request's tenant into another.
 */
@Injectable()
export class Db implements OnModuleDestroy {
  readonly pool: Pool;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    this.pool = new Pool({ connectionString: config.DATABASE_URL, max: 10 });
  }

  withTenant<T>(scope: TenantScope, fn: (tx: Tx) => Promise<T>): Promise<T> {
    if (!scope.tenantId) throw new Error('withTenant requires a tenantId');
    return this.transaction(fn, (tx) =>
      tx.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [
        scope.tenantId,
        scope.userId ?? '',
      ]),
    );
  }

  /** No tenant context: RLS returns nothing. Only for SECURITY DEFINER auth/outbox functions. */
  withoutTenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.transaction(fn);
  }

  private async transaction<T>(fn: (tx: Tx) => Promise<T>, init?: (tx: Tx) => Promise<unknown>): Promise<T> {
    const client = await this.pool.connect();
    try {
      await client.query('BEGIN');
      if (init) await init(client);
      const result = await fn(client);
      await client.query('COMMIT');
      return result;
    } catch (err) {
      await client.query('ROLLBACK').catch(() => undefined);
      throw err;
    } finally {
      client.release();
    }
  }

  async onModuleDestroy(): Promise<void> {
    await this.pool.end();
  }
}
