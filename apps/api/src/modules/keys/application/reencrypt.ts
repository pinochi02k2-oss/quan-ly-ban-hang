import { Injectable } from '@nestjs/common';
import { KeyManagement } from '../../../shared/application/keys';
import { PiiCipher, type PiiField } from '../../../shared/application/pii';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';

/** A sealed column the job may rewrite: current records, not evidence. */
export interface SealedColumn {
  name: string;
  field: PiiField;
}

export abstract class SealedColumnRepository {
  abstract columns(): readonly SealedColumn[];
  /** Rows of the column not sealed with `activeKeyId` (legacy v1 or an older data key), at most `limit`. */
  abstract stale(tx: Tx, column: string, activeKeyId: string, limit: number): Promise<{ id: string; sealed: string }[]>;
  /** Replaces the value that was read. False when the row holds another one by now: an edit or an erasure came first and stays. */
  abstract rewrite(tx: Tx, column: string, read: { id: string; sealed: string }, sealed: string): Promise<boolean>;
}

/**
 * Re-seals a shop's current personal data under its active data key (ADR-014): legacy v1 ciphertext and data
 * sealed with a retired key. Evidence stays as sealed (message bodies, export snapshots: immutable by design);
 * it remains readable because data keys are never deleted. Idempotent; run after a data-key rotation.
 */
@Injectable()
export class ReencryptTenant {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: SealedColumnRepository,
    private readonly pii: PiiCipher,
    private readonly keys: KeyManagement,
    private readonly audit: AuditLog,
  ) {}

  async execute(tenantId: string, batch = 500): Promise<Record<string, number>> {
    const active = await this.keys.activeKeyId(tenantId);
    const out: Record<string, number> = {};
    for (const col of this.repo.columns()) {
      let total = 0;
      for (;;) {
        const { read, sealed } = await this.tx.inTenant({ tenantId }, async (t) => {
          const rows = await this.repo.stale(t, col.name, active, batch);
          let sealed = 0;
          for (const r of rows) if (await this.repo.rewrite(t, col.name, r, this.pii.seal(tenantId, col.field, this.pii.open(tenantId, col.field, r.sealed)))) sealed++;
          return { read: rows.length, sealed };
        });
        total += sealed;
        if (read < batch) break;
      }
      out[col.name] = total;
    }
    await this.tx.inTenant({ tenantId }, (t) =>
      this.audit.record(t, {
        tenantId,
        actorUserId: null,
        action: 'keys.reencrypted',
        entityType: 'tenant',
        entityId: tenantId,
        data: { activeKeyId: active, ...out, actor: 'system:keys' },
      }),
    );
    return out;
  }
}
