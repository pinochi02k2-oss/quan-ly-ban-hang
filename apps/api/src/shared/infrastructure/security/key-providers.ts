import { createCipheriv, createDecipheriv, hkdfSync, randomBytes } from 'node:crypto';
import { KeyProvider } from '../../application/keys';

const seal = (kek: Buffer, plain: Buffer, aad: string) => {
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', kek, iv);
  c.setAAD(Buffer.from(aad));
  const ct = Buffer.concat([c.update(plain), c.final()]);
  return [iv, c.getAuthTag(), ct].map((b) => b.toString('base64url')).join('.');
};
const open = (kek: Buffer, wrapped: string, aad: string) => {
  const [iv, tag, ct] = wrapped.split('.');
  if (!iv || !tag || ct === undefined) throw new Error('malformed wrapped key');
  const d = createDecipheriv('aes-256-gcm', kek, Buffer.from(iv, 'base64url'));
  d.setAAD(Buffer.from(aad));
  d.setAuthTag(Buffer.from(tag, 'base64url'));
  return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]);
};

/** A failed unwrap (wrong key, tampered, another tenant) is a rejected promise, never a synchronous throw. */
const attempt = (fn: () => Buffer): Promise<Buffer> => {
  try {
    return Promise.resolve(fn());
  } catch (e) {
    return Promise.reject(e instanceof Error ? e : new Error(String(e)));
  }
};

/**
 * KEKs from the environment (`DATA_KEKS="id:base64[,id:base64…]"`, the first is active; older ones stay for
 * unwrapping until every data key is re-wrapped). Outside production, without DATA_KEKS, one KEK is derived
 * from PII_ENCRYPTION_KEY so development and tests need no extra secret. Not a KMS: the KEKs live in the
 * process; a real KMS provider replaces this one once hosting is chosen (ADR-014).
 */
export class LocalKeyProvider extends KeyProvider {
  readonly name = 'local';
  readonly simulated = false;
  private readonly keks: Map<string, Buffer>;
  private readonly active: string;

  constructor(keks: [string, Buffer][]) {
    super();
    if (keks.length === 0) throw new Error('at least one KEK is required');
    for (const [id, k] of keks) if (k.length !== 32 || !/^[A-Za-z0-9_-]{1,40}$/.test(id)) throw new Error(`invalid KEK ${id}`);
    this.keks = new Map(keks);
    this.active = keks[0]![0];
  }

  static fromConfig(c: { DATA_KEKS?: string; PII_ENCRYPTION_KEY: string }): LocalKeyProvider {
    if (c.DATA_KEKS)
      return new LocalKeyProvider(
        c.DATA_KEKS.split(',')
          .map((p) => p.split(':') as [string, string])
          .map(([id, b]) => [id, Buffer.from(b, 'base64')]),
      );
    const derived = Buffer.from(hkdfSync('sha256', Buffer.from(c.PII_ENCRYPTION_KEY, 'base64'), Buffer.alloc(0), 'lsc-local-kek-v1', 32));
    return new LocalKeyProvider([['local-derived', derived]]);
  }

  activeKekId(): string {
    return this.active;
  }

  wrap(dek: Buffer, context: string): Promise<{ wrapped: string; kekId: string }> {
    return Promise.resolve({ wrapped: seal(this.keks.get(this.active)!, dek, `kek:${this.active}:${context}`), kekId: this.active });
  }

  unwrap(wrapped: string, kekId: string, context: string): Promise<Buffer> {
    const kek = this.keks.get(kekId);
    if (!kek) return Promise.reject(new Error(`KEK ${kekId} is not available`));
    return attempt(() => open(kek, wrapped, `kek:${kekId}:${context}`));
  }
}

/**
 * A KMS simulator (ADR-010): master keys with versions, rotation and destruction. Each version is derived from a
 * seed, so separate processes (API, worker, a restored copy) agree on the keys like a shared KMS would; destroying
 * a version is local to this instance. Never bound in production (the adapter registry refuses it).
 */
export class SimulatedKms extends KeyProvider {
  readonly name = 'kms-sim';
  readonly simulated = true;
  private readonly destroyed = new Set<string>();
  private version = 1;
  readonly calls = { wrap: 0, unwrap: 0 };

  constructor(private readonly seed: Buffer) {
    super();
  }

  private get current(): string {
    return `sim-kek-${this.version}`;
  }

  private master(kekId: string): Buffer | undefined {
    if (this.destroyed.has(kekId) || !/^sim-kek-\d+$/.test(kekId)) return undefined;
    return Buffer.from(hkdfSync('sha256', this.seed, Buffer.alloc(0), `lsc-kms-sim:${kekId}`, 32));
  }

  /** A new master key version becomes active (old versions still unwrap until destroyed). */
  rotate(): string {
    this.version++;
    return this.current;
  }

  /** Destroys a master key version, as a KMS schedules it: anything still wrapped by it is lost. */
  destroy(kekId: string): void {
    if (kekId === this.current) throw new Error('the active master key cannot be destroyed');
    this.destroyed.add(kekId);
  }

  activeKekId(): string {
    return this.current;
  }

  wrap(dek: Buffer, context: string): Promise<{ wrapped: string; kekId: string }> {
    this.calls.wrap++;
    return Promise.resolve({ wrapped: seal(this.master(this.current)!, dek, `kms:${this.current}:${context}`), kekId: this.current });
  }

  unwrap(wrapped: string, kekId: string, context: string): Promise<Buffer> {
    this.calls.unwrap++;
    const kek = this.master(kekId);
    if (!kek) return Promise.reject(new Error(`master key ${kekId} is destroyed or unknown`));
    return attempt(() => open(kek, wrapped, `kms:${kekId}:${context}`));
  }
}
