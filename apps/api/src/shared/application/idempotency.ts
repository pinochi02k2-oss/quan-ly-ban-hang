import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { conflict, invalid } from './errors';
import { TransactionRunner, type TenantScope, type Tx } from './transaction';

export type BeginResult =
  | { kind: 'new' }
  | { kind: 'replay'; status: number; body: unknown }
  | { kind: 'conflict' }
  | { kind: 'in_progress' };

export abstract class IdempotencyStore {
  abstract begin(tx: Tx, p: { tenantId: string; scope: string; key: string; requestHash: string; userId: string; ttlSeconds: number }): Promise<BeginResult>;
  abstract complete(tx: Tx, p: { scope: string; key: string; status: number; body: unknown }): Promise<void>;
  abstract release(tx: Tx, p: { scope: string; key: string }): Promise<void>;
}

const KEY = /^[A-Za-z0-9._:-]{8,200}$/;
const TTL_SECONDS = 24 * 3600;

/** Deterministic JSON (sorted keys) so equivalent bodies hash identically. */
export function stableJson(value: unknown): string {
  if (value === null || typeof value !== 'object') return JSON.stringify(value) ?? 'null';
  if (Array.isArray(value)) return `[${value.map(stableJson).join(',')}]`;
  const entries = Object.entries(value as Record<string, unknown>).sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0));
  return `{${entries.map(([k, v]) => `${JSON.stringify(k)}:${stableJson(v)}`).join(',')}}`;
}

/** Application service behind the Idempotency-Key header (API_SPECIFICATION.md §1). */
@Injectable()
export class Idempotency {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly store: IdempotencyStore,
  ) {}

  /**
   * `route` is the route pattern; `params` are the values in the path. Both go into the hash with the body, so a key used
   * on one resource never answers for another: the second one gets IDEMPOTENCY_CONFLICT.
   */
  async begin(scope: TenantScope & { userId: string }, route: string, params: Record<string, unknown>, key: string | undefined, body: unknown): Promise<BeginResult> {
    if (!key) throw invalid('IDEMPOTENCY_KEY_REQUIRED');
    if (!KEY.test(key)) throw invalid('IDEMPOTENCY_KEY_INVALID');
    const requestHash = createHash('sha256').update(`${route}\n${stableJson(params)}\n${stableJson(body)}`).digest('hex');
    const r = await this.tx.inTenant(scope, (t) =>
      this.store.begin(t, { tenantId: scope.tenantId, scope: route, key, requestHash, userId: scope.userId, ttlSeconds: TTL_SECONDS }),
    );
    if (r.kind === 'conflict') throw conflict('IDEMPOTENCY_CONFLICT');
    if (r.kind === 'in_progress') throw conflict('IDEMPOTENCY_IN_PROGRESS');
    return r;
  }

  complete(scope: TenantScope, route: string, key: string, status: number, body: unknown): Promise<void> {
    return this.tx.inTenant(scope, (t) => this.store.complete(t, { scope: route, key, status, body }));
  }

  release(scope: TenantScope, route: string, key: string): Promise<void> {
    return this.tx.inTenant(scope, (t) => this.store.release(t, { scope: route, key }));
  }
}
