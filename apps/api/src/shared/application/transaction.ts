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
  /**
   * The same, without loading the shop's data keys first: for work that neither seals nor opens personal data. Loading
   * creates a missing key, which a read must not do and which fails for a shop that does not exist (11.H.2b).
   */
  inTenantWithoutKeys<T>(scope: TenantScope, fn: (tx: Tx) => Promise<T>): Promise<T> {
    return this.inTenant(scope, fn);
  }
  /** Transaction with no tenant context: RLS returns nothing. Only for SECURITY DEFINER entry points. */
  abstract withoutTenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T>;
}
