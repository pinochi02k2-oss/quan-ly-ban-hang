import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { IdempotencyStore, type BeginResult } from '../application/idempotency';
import type { Tx } from '../application/transaction';
import { execute, queryOne } from './db/sql';

const row = z.object({
  request_hash: z.string(),
  status: z.enum(['in_progress', 'completed']),
  response_status: z.number().int().nullable(),
  response_body: z.unknown(),
  expired: z.boolean(),
});

/** Expired keys removed per new key: small, so that a call never pays for a long backlog. */
const PURGE_BATCH = 50;

@Injectable()
export class PgIdempotencyStore extends IdempotencyStore {
  async begin(
    tx: Tx,
    p: { tenantId: string; scope: string; key: string; requestHash: string; userId: string; ttlSeconds: number },
  ): Promise<BeginResult> {
    for (let attempt = 0; attempt < 2; attempt++) {
      const inserted = await execute(
        tx,
        `INSERT INTO idempotency_keys (tenant_id, scope, key, request_hash, status, created_by, expires_at)
         VALUES ($1, $2, $3, $4, 'in_progress', $5, now() + make_interval(secs => $6))
         ON CONFLICT (tenant_id, scope, key) DO NOTHING`,
        [p.tenantId, p.scope, p.key, p.requestHash, p.userId, p.ttlSeconds],
      );
      if (inserted === 1) {
        await this.purgeExpired(tx);
        return { kind: 'new' };
      }

      const existing = await queryOne(
        tx,
        row,
        `SELECT request_hash, status, response_status, response_body, expires_at < now() AS expired
           FROM idempotency_keys WHERE scope = $1 AND key = $2 FOR UPDATE`,
        [p.scope, p.key],
      );
      if (!existing) continue; // released concurrently; retry the insert
      if (existing.expired) {
        await execute(tx, 'DELETE FROM idempotency_keys WHERE scope = $1 AND key = $2', [p.scope, p.key]);
        continue;
      }
      if (existing.request_hash !== p.requestHash) return { kind: 'conflict' };
      if (existing.status === 'completed' && existing.response_status !== null) {
        return { kind: 'replay', status: existing.response_status, body: existing.response_body };
      }
      return { kind: 'in_progress' };
    }
    return { kind: 'in_progress' };
  }

  /** Stored answers can hold a buyer's address, so they go once they expire. Locked rows are left to whoever holds them. */
  private async purgeExpired(tx: Tx): Promise<void> {
    await execute(
      tx,
      // MATERIALIZED: the batch is chosen once, so the limit holds whatever the plan.
      `WITH old AS MATERIALIZED (SELECT id FROM idempotency_keys WHERE expires_at < now() ORDER BY expires_at LIMIT ${PURGE_BATCH} FOR UPDATE SKIP LOCKED)
       DELETE FROM idempotency_keys k USING old WHERE k.id = old.id`,
      [],
    );
  }

  async complete(tx: Tx, p: { scope: string; key: string; status: number; body: unknown }): Promise<void> {
    await execute(
      tx,
      `UPDATE idempotency_keys SET status = 'completed', response_status = $3, response_body = $4, completed_at = now()
        WHERE scope = $1 AND key = $2 AND status = 'in_progress'`,
      [p.scope, p.key, p.status, JSON.stringify(p.body ?? null)],
    );
  }

  async release(tx: Tx, p: { scope: string; key: string }): Promise<void> {
    await execute(tx, "DELETE FROM idempotency_keys WHERE scope = $1 AND key = $2 AND status = 'in_progress'", [p.scope, p.key]);
  }
}
