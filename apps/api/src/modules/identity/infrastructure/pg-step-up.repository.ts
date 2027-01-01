import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryOne } from '../../../shared/infrastructure/db/sql';
import { StepUpRepository, type StepUpChallengeRow } from '../application/ports';

const row: z.ZodType<StepUpChallengeRow> = z.object({
  id: z.string(),
  actorUserId: z.string(),
  stepUpPolicyId: z.string(),
  policyVersion: z.string(),
  permission: z.string(),
  targetType: z.string(),
  targetId: z.string(),
  action: z.string(),
  attemptCount: z.number().int(),
  issuedAt: z.date(),
  expiresAt: z.date(),
  consumedAt: z.date().nullable(),
  correlationId: z.string(),
  quotaRefusalAuditedAt: z.date().nullable(),
});
const count = z.object({ n: z.number().int() });

const SELECT = `SELECT id, actor_user_id AS "actorUserId", step_up_policy_id AS "stepUpPolicyId", policy_version AS "policyVersion", permission,
  target_type AS "targetType", target_id AS "targetId", action, attempt_count AS "attemptCount", issued_at AS "issuedAt", expires_at AS "expiresAt",
  consumed_at AS "consumedAt", correlation_id AS "correlationId", quota_refusal_audited_at AS "quotaRefusalAuditedAt" FROM step_up_challenges`;

@Injectable()
export class PgStepUpRepository extends StepUpRepository {
  /** `NO KEY`, so that a row that only refers to the person (a payment they record, a batch they approve) does not wait (LO-2). */
  async lockActor(tx: Tx, userId: string): Promise<void> {
    await execute(tx, 'SELECT 1 FROM users WHERE id = $1 FOR NO KEY UPDATE', [userId]);
  }

  getForUpdate(tx: Tx, id: string): Promise<StepUpChallengeRow | undefined> {
    return queryOne(tx, row, `${SELECT} WHERE id = $1 FOR UPDATE`, [id]);
  }

  findReusable(tx: Tx, b: { actorUserId: string; action: string; targetType: string; targetId: string; now: Date; maxAttempts: number }): Promise<StepUpChallengeRow | undefined> {
    return queryOne(
      tx,
      row,
      `${SELECT} WHERE actor_user_id = $1 AND action = $2 AND target_type = $3 AND target_id = $4
         AND consumed_at IS NULL AND expires_at > $5 AND attempt_count < $6
       ORDER BY issued_at DESC LIMIT 1`,
      [b.actorUserId, b.action, b.targetType, b.targetId, b.now, b.maxAttempts],
    );
  }

  async countIssuedSince(tx: Tx, actorUserId: string, stepUpPolicyId: string, since: Date): Promise<number> {
    return (await queryOne(tx, count, 'SELECT count(*)::int AS n FROM step_up_challenges WHERE actor_user_id = $1 AND step_up_policy_id = $2 AND issued_at > $3', [actorUserId, stepUpPolicyId, since]))?.n ?? 0;
  }

  async slotFreesAt(tx: Tx, actorUserId: string, stepUpPolicyId: string, since: Date, limit: number): Promise<Date | undefined> {
    const r = await queryOne(
      tx,
      z.object({ at: z.date() }),
      'SELECT issued_at AS at FROM step_up_challenges WHERE actor_user_id = $1 AND step_up_policy_id = $2 AND issued_at > $3 ORDER BY issued_at DESC OFFSET $4 LIMIT 1',
      [actorUserId, stepUpPolicyId, since, limit - 1],
    );
    return r?.at;
  }

  latest(tx: Tx, actorUserId: string, stepUpPolicyId: string): Promise<StepUpChallengeRow | undefined> {
    // No row lock: issuing holds the users row, and a verification locks a challenge row before the users row (D6).
    return queryOne(tx, row, `${SELECT} WHERE actor_user_id = $1 AND step_up_policy_id = $2 ORDER BY issued_at DESC, id DESC LIMIT 1`, [actorUserId, stepUpPolicyId]);
  }

  async insert(tx: Tx, c: Omit<StepUpChallengeRow, 'id' | 'attemptCount' | 'consumedAt' | 'quotaRefusalAuditedAt'> & { tenantId: string }): Promise<StepUpChallengeRow> {
    const r = await queryOne(
      tx,
      row,
      `INSERT INTO step_up_challenges (tenant_id, actor_user_id, step_up_policy_id, policy_version, permission, target_type, target_id, action, issued_at, expires_at, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11)
       RETURNING id, actor_user_id AS "actorUserId", step_up_policy_id AS "stepUpPolicyId", policy_version AS "policyVersion", permission,
         target_type AS "targetType", target_id AS "targetId", action, attempt_count AS "attemptCount", issued_at AS "issuedAt", expires_at AS "expiresAt",
         consumed_at AS "consumedAt", correlation_id AS "correlationId", quota_refusal_audited_at AS "quotaRefusalAuditedAt"`,
      [c.tenantId, c.actorUserId, c.stepUpPolicyId, c.policyVersion, c.permission, c.targetType, c.targetId, c.action, c.issuedAt, c.expiresAt, c.correlationId],
    );
    if (!r) throw new Error('step-up challenge insert returned nothing');
    return r;
  }

  async countAttempt(tx: Tx, id: string): Promise<void> {
    await execute(tx, 'UPDATE step_up_challenges SET attempt_count = attempt_count + 1 WHERE id = $1', [id]);
  }

  async consume(tx: Tx, id: string, at: Date): Promise<void> {
    // GREATEST: an instance whose clock is behind the issuer's must not break a correct verification on the CHECK.
    await execute(tx, 'UPDATE step_up_challenges SET consumed_at = GREATEST($2::timestamptz, issued_at) WHERE id = $1 AND consumed_at IS NULL', [id, at]);
  }

  async markQuotaAudited(tx: Tx, id: string, at: Date): Promise<boolean> {
    // SKIP LOCKED: a verification holding this row waits for the users row this transaction holds; waiting here would
    // invert the lock order. A skipped mark means the refusal is not audited this time (it is refused all the same).
    const n = await execute(tx, 'UPDATE step_up_challenges SET quota_refusal_audited_at = $2 WHERE id IN (SELECT id FROM step_up_challenges WHERE id = $1 FOR UPDATE SKIP LOCKED)', [id, at]);
    return n === 1;
  }

  async countFailuresSince(tx: Tx, actorUserId: string, since: Date): Promise<number> {
    return (await queryOne(tx, count, 'SELECT count(*)::int AS n FROM step_up_failed_verifications WHERE actor_user_id = $1 AND occurred_at > $2', [actorUserId, since]))?.n ?? 0;
  }

  async recordFailure(tx: Tx, f: { tenantId: string; actorUserId: string; challengeId: string; stepUpPolicyId: string; occurredAt: Date; reasonCode: 'WRONG_CODE' | 'STEP_ALREADY_USED'; correlationId: string }): Promise<void> {
    await execute(
      tx,
      `INSERT INTO step_up_failed_verifications (tenant_id, actor_user_id, challenge_id, step_up_policy_id, occurred_at, reason_code, correlation_id)
       VALUES ($1, $2, $3, $4, $5, $6, $7)`,
      [f.tenantId, f.actorUserId, f.challengeId, f.stepUpPolicyId, f.occurredAt, f.reasonCode, f.correlationId],
    );
  }
}
