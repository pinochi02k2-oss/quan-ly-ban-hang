import { Injectable } from "@nestjs/common";
import { z } from "zod";
import { conflict } from "../../../shared/application/errors";
import type { Tx } from "../../../shared/application/transaction";
import {
  execute,
  queryMany,
  queryOne,
} from "../../../shared/infrastructure/db/sql";
import {
  PolicyRepository,
  type PolicyVersionRow,
} from "../application/policies";
import type { PolicyKey } from "../domain/policies";

const row: z.ZodType<PolicyVersionRow> = z.object({
  id: z.string(),
  key: z.enum([
    "shipping_fee",
    "payment_rules",
    "reconciliation",
    "approval",
    "ai",
    "messaging",
  ]),
  version: z.number().int(),
  value: z.unknown(),
  status: z.enum(["PROPOSED", "ACTIVE", "SUPERSEDED", "REJECTED"]),
  reason: z.string(),
  proposedBy: z.string(),
  proposedAt: z.date(),
  decidedBy: z.string().nullable(),
  decidedAt: z.date().nullable(),
  activeFrom: z.date().nullable(),
});
const SELECT = `SELECT id, key, version, value, status, reason, proposed_by AS "proposedBy", proposed_at AS "proposedAt",
  decided_by AS "decidedBy", decided_at AS "decidedAt", active_from AS "activeFrom" FROM automation_policies`;

function pgCode(err: unknown): string | undefined {
  return typeof err === "object" &&
    err !== null &&
    "code" in err &&
    typeof err.code === "string"
    ? err.code
    : undefined;
}

@Injectable()
export class PgPolicyRepository extends PolicyRepository {
  active(tx: Tx, key: PolicyKey): Promise<PolicyVersionRow | undefined> {
    return queryOne(tx, row, `${SELECT} WHERE key = $1 AND status = 'ACTIVE'`, [
      key,
    ]);
  }

  history(tx: Tx, key: PolicyKey): Promise<PolicyVersionRow[]> {
    return queryMany(
      tx,
      row,
      `${SELECT} WHERE key = $1 ORDER BY version DESC`,
      [key],
    );
  }

  get(tx: Tx, id: string, lock = false): Promise<PolicyVersionRow | undefined> {
    return queryOne(
      tx,
      row,
      `${SELECT} WHERE id = $1${lock ? " FOR UPDATE" : ""}`,
      [id],
    );
  }

  async propose(
    tx: Tx,
    p: {
      tenantId: string;
      key: PolicyKey;
      value: unknown;
      reason: string;
      proposedBy: string;
    },
  ): Promise<string> {
    try {
      const r = await queryOne(
        tx,
        z.object({ id: z.string() }),
        `INSERT INTO automation_policies (tenant_id, key, version, value, reason, proposed_by)
         VALUES ($1, $2, (SELECT coalesce(max(version), 0) + 1 FROM automation_policies WHERE key = $2), $3::jsonb, $4, $5) RETURNING id`,
        [p.tenantId, p.key, JSON.stringify(p.value), p.reason, p.proposedBy],
      );
      if (!r) throw new Error("policy insert returned no id");
      return r.id;
    } catch (err) {
      if (pgCode(err) === "23505")
        throw conflict("POLICY_PROPOSAL_OPEN", { key: p.key });
      throw err;
    }
  }

  async activate(tx: Tx, id: string, decidedBy: string): Promise<void> {
    await execute(
      tx,
      "UPDATE automation_policies SET status = 'SUPERSEDED' WHERE status = 'ACTIVE' AND key = (SELECT key FROM automation_policies WHERE id = $1)",
      [id],
    );
    await execute(
      tx,
      "UPDATE automation_policies SET status = 'ACTIVE', decided_by = $2, decided_at = now(), active_from = now() WHERE id = $1 AND status = 'PROPOSED'",
      [id, decidedBy],
    );
  }

  async reject(tx: Tx, id: string, decidedBy: string): Promise<void> {
    await execute(
      tx,
      "UPDATE automation_policies SET status = 'REJECTED', decided_by = $2, decided_at = now() WHERE id = $1 AND status = 'PROPOSED'",
      [id, decidedBy],
    );
  }

  async isShopOwner(tx: Tx, membershipId: string): Promise<boolean> {
    const r = await queryOne(
      tx,
      z.object({ ok: z.boolean() }),
      "SELECT EXISTS (SELECT 1 FROM tenant_member_roles mr JOIN roles r ON r.tenant_id = mr.tenant_id AND r.id = mr.role_id WHERE mr.membership_id = $1 AND r.code = 'shop_owner' AND r.is_system) AS ok",
      [membershipId],
    );
    return r?.ok ?? false;
  }
}
