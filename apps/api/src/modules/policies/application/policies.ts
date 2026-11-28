import { Injectable } from "@nestjs/common";
import type { AuthContext } from "../../../shared/domain/auth-context";
import {
  conflict,
  forbidden,
  invalid,
  notFound,
} from "../../../shared/application/errors";
import {
  TransactionRunner,
  type Tx,
} from "../../../shared/application/transaction";
import { AuditLog } from "../../audit/application/audit-log.port";
import { Outbox } from "../../outbox/application/outbox.port";
import {
  POLICY_DEFAULTS,
  POLICY_KEYS,
  POLICY_SCHEMAS,
  type PolicyKey,
  type PolicyValue,
} from "../domain/policies";

export type PolicyStatus = "PROPOSED" | "ACTIVE" | "SUPERSEDED" | "REJECTED";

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

export abstract class PolicyRepository {
  abstract active(
    tx: Tx,
    key: PolicyKey,
  ): Promise<PolicyVersionRow | undefined>;
  abstract history(tx: Tx, key: PolicyKey): Promise<PolicyVersionRow[]>;
  abstract get(
    tx: Tx,
    id: string,
    lock?: boolean,
  ): Promise<PolicyVersionRow | undefined>;
  /** Throws a conflict when a proposal for the key is already open. */
  abstract propose(
    tx: Tx,
    p: {
      tenantId: string;
      key: PolicyKey;
      value: unknown;
      reason: string;
      proposedBy: string;
    },
  ): Promise<string>;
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
  constructor(private readonly repo: PolicyRepository) {}

  async get<K extends PolicyKey>(tx: Tx, key: K): Promise<EffectivePolicy<K>> {
    const row = await this.repo.active(tx, key);
    if (!row)
      return { value: POLICY_DEFAULTS[key], version: null, approvedBy: null };
    // Values were validated when proposed; parsing again protects against a hand-edited row.
    const parsed = POLICY_SCHEMAS[key].safeParse(row.value);
    if (!parsed.success)
      throw new Error(`active policy ${key} v${row.version} is invalid`);
    return {
      value: parsed.data as PolicyValue<K>,
      version: row.version,
      approvedBy: row.decidedBy,
    };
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
        out.push({
          key,
          effective: eff.value,
          activeVersion: eff.version,
          isDefault: eff.version === null,
          history: await this.repo.history(t, key),
        });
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
  execute(
    auth: AuthContext,
    key: string,
    value: unknown,
    reason: string,
  ): Promise<PolicyVersionRow> {
    if (!(POLICY_KEYS as string[]).includes(key)) throw notFound();
    const k = key as PolicyKey;
    const parsed = POLICY_SCHEMAS[k].safeParse(value);
    if (!parsed.success)
      throw invalid("POLICY_VALUE_INVALID", {
        issues: parsed.error.issues.map((i) => ({
          path: i.path.join("."),
          message: i.message,
        })),
      });
    return this.tx.inTenant(auth, async (t) => {
      const id = await this.repo.propose(t, {
        tenantId: auth.tenantId,
        key: k,
        value: parsed.data,
        reason,
        proposedBy: auth.userId,
      });
      const row = await this.repo.get(t, id);
      if (!row) throw notFound();
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: "policy.proposed",
        entityType: "automation_policy",
        entityId: id,
        data: { key: k, version: row.version, value: parsed.data, reason },
      });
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

  execute(
    auth: AuthContext,
    id: string,
    decision: "APPROVE" | "REJECT",
  ): Promise<PolicyVersionRow> {
    return this.tx.inTenant(auth, async (t) => {
      const row = await this.repo.get(t, id, true);
      if (!row) throw notFound();
      if (row.status !== "PROPOSED")
        throw conflict("POLICY_NOT_PROPOSED", { status: row.status });
      if (
        auth.actor.kind !== "user" ||
        !(await this.repo.isShopOwner(t, auth.membershipId))
      )
        throw forbidden("SHOP_OWNER_REQUIRED");
      const previous = await this.repo.active(t, row.key);
      if (decision === "APPROVE") await this.repo.activate(t, id, auth.userId);
      else await this.repo.reject(t, id, auth.userId);
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: decision === "APPROVE" ? "policy.activated" : "policy.rejected",
        entityType: "automation_policy",
        entityId: id,
        data: {
          key: row.key,
          version: row.version,
          previousVersion: previous?.version ?? null,
          value: row.value,
        },
      });
      // Consumers recompute what depends on the policy (order payment summaries).
      if (decision === "APPROVE")
        await this.outbox.enqueue(t, auth.tenantId, "policy.activated", {
          key: row.key,
          version: row.version,
        });
      const after = await this.repo.get(t, id);
      if (!after) throw notFound();
      return after;
    });
  }
}
