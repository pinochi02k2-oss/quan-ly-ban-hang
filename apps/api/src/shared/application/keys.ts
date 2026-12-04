/**
 * Envelope encryption (ADR-014). A key provider holds the key-encryption keys (KEKs) and only ever wraps or
 * unwraps a shop's data keys; the data keys encrypt the personal data. A KMS is one provider, the local provider
 * (KEKs from the environment) another.
 */
export abstract class KeyProvider {
  abstract readonly name: string;
  abstract readonly simulated: boolean;
  /** The KEK new wraps use. */
  abstract activeKekId(): string;
  /** `context` is bound to the wrap (the tenant): a wrapped key moved to another tenant does not unwrap. */
  abstract wrap(dek: Buffer, context: string): Promise<{ wrapped: string; kekId: string }>;
  abstract unwrap(wrapped: string, kekId: string, context: string): Promise<Buffer>;
}

/** Key lifecycle for operations (not a public API): rotate a shop's data key, re-wrap under the active KEK. */
export abstract class KeyManagement {
  /** A new data key becomes active; the old one is retired (still decrypts, never deleted). */
  abstract rotateDataKey(tenantId: string): Promise<{ version: number; keyId: string }>;
  /** Re-wraps every data key of the shop under the provider's active KEK (no data is rewritten). */
  abstract rewrapDataKeys(tenantId: string): Promise<number>;
  abstract activeKeyId(tenantId: string): Promise<string>;
  /** Drops the cached keys (as a restart would), so the next use unwraps them again. */
  abstract forget(tenantId: string): void;
}
