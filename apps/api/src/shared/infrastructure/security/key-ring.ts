import { randomBytes } from 'node:crypto';
import { z } from 'zod';
import { KeyManagement, type KeyProvider } from '../../application/keys';
import type { Db } from '../db/db';
import { execute, queryMany, queryOne } from '../db/sql';

interface Loaded {
  at: number;
  activeId: string;
  keys: Map<string, Buffer>;
}

const keyRow = z.object({ id: z.string(), version: z.number(), wrapped: z.string(), kekProvider: z.string(), kekId: z.string(), status: z.enum(['ACTIVE', 'RETIRED']) });
const SELECT = 'SELECT id, version, wrapped_key AS wrapped, kek_provider AS "kekProvider", kek_id AS "kekId", status FROM tenant_data_keys ORDER BY version';
/** Another instance may rotate a key: re-read every 5 minutes (an old key still decrypts meanwhile). */
const TTL_MS = 5 * 60_000;

/**
 * The shop's unwrapped data keys, cached in memory (ADR-014). `ensure` runs before every tenant transaction
 * (Db.inTenant), so PiiCipher keeps its synchronous seal/open. A shop's first data key is created and committed
 * in its own transaction, never inside the caller's (a rolled-back caller must not leave data sealed under a
 * key that was never stored).
 */
export class KeyRing extends KeyManagement {
  private readonly cache = new Map<string, Loaded>();

  constructor(
    private readonly db: Db,
    private readonly provider: KeyProvider,
    private readonly now: () => number = () => Date.now(),
  ) {
    super();
  }

  private context = (tenantId: string) => `tenant:${tenantId}`;

  async ensure(tenantId: string): Promise<void> {
    const c = this.cache.get(tenantId);
    if (c && this.now() - c.at < TTL_MS) return;
    await this.load(tenantId);
  }

  private async load(tenantId: string): Promise<Loaded> {
    let rows = await this.db.inTenantRaw({ tenantId }, (t) => queryMany(t, keyRow, SELECT));
    if (!rows.some((r) => r.status === 'ACTIVE')) {
      await this.create(tenantId, (rows.at(-1)?.version ?? 0) + 1, rows.length > 0);
      rows = await this.db.inTenantRaw({ tenantId }, (t) => queryMany(t, keyRow, SELECT));
    }
    const keys = new Map<string, Buffer>();
    for (const r of rows) keys.set(r.id, await this.provider.unwrap(r.wrapped, r.kekId, this.context(tenantId)));
    const active = rows.find((r) => r.status === 'ACTIVE');
    if (!active) throw new Error(`no active data key for tenant ${tenantId}`);
    const loaded = { at: this.now(), activeId: active.id, keys };
    this.cache.set(tenantId, loaded);
    return loaded;
  }

  private async create(tenantId: string, version: number, retireCurrent: boolean): Promise<string | undefined> {
    const { wrapped, kekId } = await this.provider.wrap(randomBytes(32), this.context(tenantId));
    return this.db.inTenantRaw({ tenantId }, async (t) => {
      if (retireCurrent) await execute(t, "UPDATE tenant_data_keys SET status = 'RETIRED' WHERE status = 'ACTIVE'");
      // A concurrent first use may have created it: the unique indexes make one of the two a no-op.
      const r = await queryOne(
        t,
        z.object({ id: z.string() }),
        'INSERT INTO tenant_data_keys (tenant_id, version, wrapped_key, kek_provider, kek_id) VALUES ($1, $2, $3, $4, $5) ON CONFLICT DO NOTHING RETURNING id',
        [tenantId, version, wrapped, this.provider.name, kekId],
      );
      return r?.id;
    });
  }

  /** The active key for new seals; undefined when the tenant's keys are not loaded (legacy v1 is written then). */
  active(tenantId: string): { id: string; key: Buffer } | undefined {
    const c = this.cache.get(tenantId);
    if (!c) return undefined;
    return { id: c.activeId, key: c.keys.get(c.activeId)! };
  }

  key(tenantId: string, keyId: string): Buffer | undefined {
    return this.cache.get(tenantId)?.keys.get(keyId);
  }

  async rotateDataKey(tenantId: string): Promise<{ version: number; keyId: string }> {
    const rows = await this.db.inTenantRaw({ tenantId }, (t) => queryMany(t, keyRow, SELECT));
    const version = (rows.at(-1)?.version ?? 0) + 1;
    await this.create(tenantId, version, true);
    const loaded = await this.load(tenantId);
    return { version, keyId: loaded.activeId };
  }

  async rewrapDataKeys(tenantId: string): Promise<number> {
    const rows = await this.db.inTenantRaw({ tenantId }, (t) => queryMany(t, keyRow, SELECT));
    const target = this.provider.activeKekId();
    let n = 0;
    for (const r of rows) {
      if (r.kekId === target && r.kekProvider === this.provider.name) continue;
      const dek = await this.provider.unwrap(r.wrapped, r.kekId, this.context(tenantId));
      const next = await this.provider.wrap(dek, this.context(tenantId));
      await this.db.inTenantRaw({ tenantId }, (t) =>
        execute(t, 'UPDATE tenant_data_keys SET wrapped_key = $2, kek_id = $3, kek_provider = $4, rewrapped_at = now() WHERE id = $1', [
          r.id,
          next.wrapped,
          next.kekId,
          this.provider.name,
        ]),
      );
      n++;
    }
    return n;
  }

  async activeKeyId(tenantId: string): Promise<string> {
    await this.ensure(tenantId);
    return this.cache.get(tenantId)!.activeId;
  }

  forget(tenantId: string): void {
    this.cache.delete(tenantId);
  }
}
