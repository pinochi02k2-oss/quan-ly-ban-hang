declare const txBrand: unique symbol;

/**
 * Opaque handle to one database transaction. Application code passes it to repositories but can
 * never use it directly; only infrastructure can unwrap it (ADR-002).
 */
export interface Tx {
  readonly [txBrand]: true;
}

export type ActorKind = 'user' | 'operator' | 'system';

export interface TenantScope {
  tenantId: string;
  userId?: string | null;
}

/** Unit of work. Every use case runs inside exactly one of these. */
export abstract class TransactionRunner {
  /** Transaction with the RLS tenant context set (transaction-local). */
  abstract inTenant<T>(scope: TenantScope, fn: (tx: Tx) => Promise<T>): Promise<T>;
  /** Transaction with no tenant context: RLS returns nothing. Only for SECURITY DEFINER entry points. */
  abstract withoutTenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}
