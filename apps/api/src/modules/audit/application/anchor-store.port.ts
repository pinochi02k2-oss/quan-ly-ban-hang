import type { AuditAnchor } from '../domain/anchors';

/** A second anchor for the same position with another hash: the store refuses it (write-once). */
export class AnchorConflictError extends Error {
  constructor(
    readonly tenantId: string,
    readonly seq: number,
  ) {
    super(`an anchor for tenant ${tenantId} at seq ${seq} already exists with another hash`);
  }
}

/**
 * Write-once store for audit anchors, outside the database (ADR-015). A real one (object storage with a
 * compliance-mode retention lock, or a transparency log) is bound once hosting is chosen.
 */
export abstract class AuditAnchorStore {
  abstract readonly name: string;
  abstract readonly simulated: boolean;
  /** False when anchoring is switched off (AUDIT_ANCHOR_STORE=disabled). */
  abstract readonly enabled: boolean;
  /** Writes once. The same hash again is a no-op ('exists'); another hash throws AnchorConflictError. */
  abstract put(anchor: AuditAnchor): Promise<'written' | 'exists'>;
  abstract list(tenantId: string): Promise<AuditAnchor[]>;
}

export class DisabledAnchorStore extends AuditAnchorStore {
  readonly name = 'disabled';
  readonly simulated = false;
  readonly enabled = false;
  put(): Promise<'written' | 'exists'> {
    return Promise.reject(new Error('audit anchoring is disabled'));
  }
  list(): Promise<AuditAnchor[]> {
    return Promise.resolve([]);
  }
}
