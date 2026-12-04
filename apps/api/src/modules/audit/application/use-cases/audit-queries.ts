import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Clock } from '../../../../shared/application/clock';
import { TransactionRunner } from '../../../../shared/application/transaction';
import { compareAnchors, type AnchorCheck } from '../../domain/anchors';
import { AuditAnchorStore } from '../anchor-store.port';
import { AuditLog, type AuditChainStatus, type AuditEventView } from '../audit-log.port';

@Injectable()
export class ListAuditEvents {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, afterSeq: number, limit: number): Promise<AuditEventView[]> {
    return this.tx.inTenant(auth, (t) => this.audit.list(t, afterSeq, limit));
  }
}

export type AnchorStatus = ({ enabled: true; store: string } & AnchorCheck) | { enabled: false; store: string };

/**
 * The chain recomputed (audit_verify_chain) and compared with its anchors outside the database (ADR-015).
 * `ok` is true only when both agree: a consistent rewrite or a cut tail passes the first but not the second.
 */
@Injectable()
export class VerifyAuditChain {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly audit: AuditLog,
    private readonly anchors: AuditAnchorStore,
  ) {}

  async execute(auth: { tenantId: string }): Promise<AuditChainStatus & { anchors: AnchorStatus }> {
    const anchors = await this.anchors.list(auth.tenantId);
    return this.tx.inTenant(auth, async (t) => {
      const chain = await this.audit.verifyCurrentTenant(t);
      if (!this.anchors.enabled) return { ...chain, anchors: { enabled: false, store: this.anchors.name } };
      const check = compareAnchors(
        anchors,
        await this.audit.hashesAt(
          t,
          anchors.map((a) => a.seq),
        ),
      );
      return { ...chain, ok: chain.ok && check.ok, anchors: { enabled: true, store: this.anchors.name, ...check } };
    });
  }
}

export type AnchorResult = { status: 'anchored' | 'unchanged'; seq: number; hash: string } | { status: 'empty' | 'disabled' };

/**
 * Copies the shop's audit head (seq, hash) to the write-once anchor store (10.7). Scheduled per shop
 * (`audit.anchor`) and run by `npm run audit:anchor`. The head is read from committed data, then written after
 * the transaction, so an anchor never names an event that was rolled back. Anchoring changes nothing in the
 * database, so it records no audit event (which would move the head again).
 */
@Injectable()
export class AnchorAuditHead {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly audit: AuditLog,
    private readonly anchors: AuditAnchorStore,
    private readonly clock: Clock,
  ) {}

  async execute(actor: { tenantId: string }): Promise<AnchorResult> {
    if (!this.anchors.enabled) return { status: 'disabled' };
    const head = await this.tx.inTenant(actor, (t) => this.audit.head(t));
    if (!head) return { status: 'empty' };
    const latest = (await this.anchors.list(actor.tenantId)).at(-1);
    if (latest?.seq === head.seq && latest.hash === head.hash) return { status: 'unchanged', ...head };
    await this.anchors.put({ tenantId: actor.tenantId, seq: head.seq, hash: head.hash, anchoredAt: new Date(this.clock.now()).toISOString() });
    return { status: 'anchored', ...head };
  }
}
