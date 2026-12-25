import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { containsContactData } from '../../../shared/domain/contact-data';
import { conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { Outbox } from '../../outbox/application/outbox.port';
import { POLICY_DEFAULTS, POLICY_KEYS, POLICY_SCHEMAS, type PolicyKey, type PolicyValue } from '../domain/policies';

export type PolicyStatus = 'PROPOSED' | 'ACTIVE' | 'SUPERSEDED' | 'REJECTED';

export interface PolicyVersionRow {
  id: string;
  key: PolicyKey;
  version: number;
  value: unknown;
  status: PolicyStatus;
  reason: string;
  proposedBy: string;
  proposedAt: Date;
  decidedBy: string | null;
  decidedAt: Date | null;
  activeFrom: Date | null;
}

/** The policies that the money of an order depends on (`OrderService.financialPolicy`). */
export const MONEY_POLICIES = ['payment_rules', 'shipping_fee'] as const satisfies readonly PolicyKey[];

export abstract class PolicyRepository {
  /** Locks the heads of these policies for a transaction that reads them, by key, until its commit. Throws when a head is missing. */
  abstract lockHeads(tx: Tx, keys: readonly PolicyKey[]): Promise<void>;
  /** Locks the head of a policy to approve a version of it. Waits for every reader, but only for a few seconds: then the conflict POLICY_BUSY. */
  abstract lockHeadForApproval(tx: Tx, key: PolicyKey): Promise<void>;
  abstract active(tx: Tx, key: PolicyKey): Promise<PolicyVersionRow | undefined>;
  /** The active version or, when there is none, the last one that was active. One statement, so an approval at the same moment cannot hide both. */
  abstract lastApproved(tx: Tx, key: PolicyKey): Promise<PolicyVersionRow | undefined>;
  abstract history(tx: Tx, key: PolicyKey): Promise<PolicyVersionRow[]>;
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<PolicyVersionRow | undefined>;
  /** Throws a conflict when a proposal for the key is already open. */
  abstract propose(tx: Tx, p: { tenantId: string; key: PolicyKey; value: unknown; reason: string; proposedBy: string }): Promise<string>;
  abstract activate(tx: Tx, id: string, decidedBy: string): Promise<void>;
  abstract reject(tx: Tx, id: string, decidedBy: string): Promise<void>;
  /** True when the membership holds the shop_owner role. */
  abstract isShopOwner(tx: Tx, membershipId: string): Promise<boolean>;
}

export interface EffectivePolicy<K extends PolicyKey> {
  value: PolicyValue<K>;
  /** null = the built-in default (no approved version yet). */
  version: number | null;
  approvedBy: string | null;
}

/** Effective policy values for calculations, with the version that produced them (for audit and hashing). */
@Injectable()
export class PolicyReader {
  private readonly held = new WeakMap<Tx, Set<PolicyKey>>();

  constructor(private readonly repo: PolicyRepository) {}

  /**
   * For a transaction that must not commit with an older policy than the one in force (ADR-016 §3.2, N-1): no version of these policies is
   * approved until its commit. It comes before the first `get`, which then sees the approval this may have waited for, and before the locks
   * on orders.
   */
  async lock(tx: Tx, keys: readonly PolicyKey[]): Promise<void> {
    await this.repo.lockHeads(tx, keys);
    this.held.set(tx, new Set([...(this.held.get(tx) ?? []), ...keys]));
  }

  /** Whether this transaction has locked all of them. The handle of a transaction is never used again, so an earlier one does not count. */
  isLocked(tx: Tx, keys: readonly PolicyKey[]): boolean {
    const held = this.held.get(tx);
    return keys.every((key) => held?.has(key));
  }

  async get<K extends PolicyKey>(tx: Tx, key: K): Promise<EffectivePolicy<K>> {
    const row = await this.repo.lastApproved(tx, key);
    if (!row) return { value: POLICY_DEFAULTS[key], version: null, approvedBy: null };
    // The default is only for a policy that nobody ever approved (N-1). No approval leaves such a gap; only a change by hand can.
    if (row.status !== 'ACTIVE') throw new Error(`policy ${key} was approved before (v${row.version}) but has no active version`);
    // Values were validated when proposed; parsing again protects against a hand-edited row.
    const parsed = POLICY_SCHEMAS[key].safeParse(row.value);
    if (!parsed.success) throw new Error(`active policy ${key} v${row.version} is invalid`);
    return { value: parsed.data as PolicyValue<K>, version: row.version, approvedBy: row.decidedBy };
  }
}

export interface PolicyView {
  key: PolicyKey;
  effective: unknown;
  activeVersion: number | null;
  isDefault: boolean;
  history: PolicyVersionRow[];
}

@Injectable()
export class ListPolicies {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: PolicyRepository,
    private readonly reader: PolicyReader,
  ) {}

  execute(auth: AuthContext): Promise<PolicyView[]> {
    return this.tx.inTenant(auth, async (t) => {
      const out: PolicyView[] = [];
      for (const key of POLICY_KEYS) {
        const eff = await this.reader.get(t, key);
        out.push({ key, effective: eff.value, activeVersion: eff.version, isDefault: eff.version === null, history: await this.repo.history(t, key) });
      }
      return out;
    });
  }
}

@Injectable()
export class ProposePolicy {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: PolicyRepository,
    private readonly audit: AuditLog,
  ) {}

  /** Validated against the key's strict schema; nothing changes until the shop owner approves. */
  execute(auth: AuthContext, key: string, value: unknown, reason: string): Promise<PolicyVersionRow> {
    if (!(POLICY_KEYS as string[]).includes(key)) throw notFound();
    const k = key as PolicyKey;
    const parsed = POLICY_SCHEMAS[k].safeParse(value);
    if (!parsed.success) throw invalid('POLICY_VALUE_INVALID', { issues: parsed.error.issues.map((i) => ({ path: i.path.join('.'), message: i.message })) });
    if (containsContactData(reason)) throw invalid('CONTACT_DATA_IN_NOTE');
    return this.tx.inTenant(auth, async (t) => {
      const id = await this.repo.propose(t, { tenantId: auth.tenantId, key: k, value: parsed.data, reason, proposedBy: auth.userId });
      const row = await this.repo.get(t, id);
      if (!row) throw notFound();
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'policy.proposed', entityType: 'automation_policy', entityId: id, data: { key: k, version: row.version, value: parsed.data, reason } });
      return row;
    });
  }
}

/** Only the shop owner activates a policy version (AUTOMATION_WORKFLOWS §9: owner-approved). */
@Injectable()
export class DecidePolicy {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: PolicyRepository,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, id: string, decision: 'APPROVE' | 'REJECT'): Promise<PolicyVersionRow> {
    return this.tx.inTenant(auth, async (t) => {
      // The head of the policy first, then the proposal (ADR-016 §3.2, N-1): decisions and submissions that have read this policy commit
      // before the approval, later ones wait for it and read the new version. A call that is refused anyway does not wait.
      if (decision === 'APPROVE') await this.repo.lockHeadForApproval(t, (await this.decidable(t, auth, id, false)).key);
      const row = await this.decidable(t, auth, id, true);
      const previous = await this.repo.active(t, row.key);
      if (decision === 'APPROVE') await this.repo.activate(t, id, auth.userId);
      else await this.repo.reject(t, id, auth.userId);
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: decision === 'APPROVE' ? 'policy.activated' : 'policy.rejected',
        entityType: 'automation_policy',
        entityId: id,
        data: { key: row.key, version: row.version, previousVersion: previous?.version ?? null, value: row.value },
      });
      // Consumers recompute what depends on the policy (order payment summaries).
      if (decision === 'APPROVE') await this.outbox.enqueue(t, auth.tenantId, 'policy.activated', { key: row.key, version: row.version });
      const after = await this.repo.get(t, id);
      if (!after) throw notFound();
      return after;
    });
  }

  /** The proposal, when it is still open and this person may decide on it. */
  private async decidable(t: Tx, auth: AuthContext, id: string, lock: boolean): Promise<PolicyVersionRow> {
    const row = await this.repo.get(t, id, lock);
    if (!row) throw notFound();
    if (row.status !== 'PROPOSED') throw conflict('POLICY_NOT_PROPOSED', { status: row.status });
    if (auth.actor.kind !== 'user' || !(await this.repo.isShopOwner(t, auth.membershipId))) throw forbidden('SHOP_OWNER_REQUIRED');
    return row;
  }
}
