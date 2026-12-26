import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Clock } from '../../../../shared/application/clock';
import { AppError, conflict, forbidden, invalid, unauthenticated } from '../../../../shared/application/errors';
import { isPermission } from '../../../../shared/domain/permissions';
import { TransactionRunner, type Tx } from '../../../../shared/application/transaction';
import { AuditLog } from '../../../audit/application/audit-log.port';
import { protectedAction, STEP_UP_LIMITS, STEP_UP_POLICY_VERSION, type StepUpRefusal } from '../../domain/step-up';
import { StepUpRepository } from '../ports';
import { TotpChecker } from '../totp-checker';

export interface StepUpTarget {
  action: string;
  targetType: string;
  targetId: string;
}

export interface IssuedChallenge {
  challengeId: string;
  action: string;
  targetType: string;
  targetId: string;
  expiresAt: Date;
  /** True when an unexpired challenge of the same binding was returned instead of a new one (not counted in the quota). */
  reused: boolean;
}

/** What a protected action's audit record carries about the step-up: the method and the time step, never the code. */
export interface StepUpProof {
  method: 'totp';
  step: number;
}

/**
 * First request of a step-up (ADR-016 §3.4, O-22 D1–D8): a challenge bound to the actor, the tenant, the protected
 * action, its permission and the target; five minutes; one use. Serialised per actor by the lock of the user's row
 * (D6; issuing takes no challenge row lock). An unexpired challenge of the same binding is returned again and does
 * not count. At most three new challenges per actor, tenant and action in 15 minutes (D3): beyond that the request is
 * refused, and the first refusal of each 15-minute window is audited (Round 26) in a transaction that commits before
 * the refusal is thrown. The target's existence is not checked here (founder decision 11.B.3 Q2): the action checks
 * it, and a challenge for a wrong target never matches.
 */
@Injectable()
export class IssueStepUpChallenge {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: StepUpRepository,
    private readonly audit: AuditLog,
    private readonly clock: Clock,
  ) {}

  async execute(auth: AuthContext, target: StepUpTarget): Promise<IssuedChallenge> {
    const p = protectedAction(target.action);
    if (!p) throw invalid('UNKNOWN_STEP_UP_ACTION', { action: target.action });
    if (target.targetType !== p.targetType) throw invalid('STEP_UP_TARGET_TYPE', { expected: p.targetType });
    if (auth.actor.kind === 'operator') throw forbidden('OPERATOR_NOT_ALLOWED'); // O-19
    if (!isPermission(p.permission) || !auth.permissions.has(p.permission)) throw forbidden('FORBIDDEN');
    if (!auth.totpEnabled) throw conflict('MFA_NOT_ENROLLED');

    const out = await this.tx.inTenant(auth, async (t): Promise<{ issued: IssuedChallenge } | { quota: number }> => {
      await this.repo.lockActor(t, auth.userId);
      const now = new Date(this.clock.now());
      const reusable = await this.repo.findReusable(t, { actorUserId: auth.userId, action: p.action, targetType: target.targetType, targetId: target.targetId, now, maxAttempts: STEP_UP_LIMITS.attemptsPerChallenge });
      if (reusable) return { issued: { challengeId: reusable.id, action: p.action, targetType: reusable.targetType, targetId: reusable.targetId, expiresAt: reusable.expiresAt, reused: true } };

      const since = new Date(now.getTime() - STEP_UP_LIMITS.windowMs);
      const issued = await this.repo.countIssuedSince(t, auth.userId, p.action, since);
      if (issued >= STEP_UP_LIMITS.challengesPerAction) {
        const latest = await this.repo.latest(t, auth.userId, p.action);
        if (latest && (!latest.quotaRefusalAuditedAt || latest.quotaRefusalAuditedAt.getTime() <= since.getTime()) && (await this.repo.markQuotaAudited(t, latest.id, now))) {
          await this.audit.record(t, {
            tenantId: auth.tenantId,
            actorUserId: auth.userId,
            action: 'auth.step_up.quota_exceeded',
            entityType: 'step_up_policy',
            entityId: p.action,
            data: { action: p.action, policyVersion: STEP_UP_POLICY_VERSION, issuedInWindow: issued, limit: STEP_UP_LIMITS.challengesPerAction },
          });
        }
        // Retry-After: when the oldest of the challenges that fill the quota leaves the window.
        const leaves = (await this.repo.slotFreesAt(t, auth.userId, p.action, since, STEP_UP_LIMITS.challengesPerAction)) ?? now;
        return { quota: Math.max(1, Math.ceil((leaves.getTime() + STEP_UP_LIMITS.windowMs - now.getTime()) / 1000)) };
      }

      const c = await this.repo.insert(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        stepUpPolicyId: p.action,
        policyVersion: STEP_UP_POLICY_VERSION,
        permission: p.permission,
        targetType: target.targetType,
        targetId: target.targetId,
        action: p.action,
        issuedAt: now,
        expiresAt: new Date(now.getTime() + STEP_UP_LIMITS.challengeTtlMs),
        correlationId: randomUUID(),
      });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'auth.step_up.challenge_issued',
        entityType: 'step_up_challenge',
        entityId: c.id,
        data: { action: p.action, targetType: c.targetType, targetId: c.targetId, policyVersion: c.policyVersion, expiresAt: c.expiresAt.toISOString() },
      });
      return { issued: { challengeId: c.id, action: p.action, targetType: c.targetType, targetId: c.targetId, expiresAt: c.expiresAt, reused: false } };
    });
    // Commit, then refuse (Round 19): the audit of the refusal is already committed.
    if ('quota' in out) throw new AppError('RATE_LIMITED', 'STEP_UP_QUOTA_EXCEEDED', 'Too many step-up challenges', { retryAfterSeconds: out.quota });
    return out.issued;
  }
}

/**
 * Second request of a step-up, inside the transaction of the protected action (D1): the code is checked, the step
 * and the challenge are consumed and the action's mutation runs in one transaction, so no verified proof waits.
 * Lock order: the challenge row, then the user's row (D6), then whatever the action locks (STP-08). The audit lock comes
 * last by itself: `Db` writes the entries just before the commit (ADR-023, LO-1).
 *
 * A wrong or already-used code is recorded (`step_up_failed_verifications`, `auth.step_up.verification_failed`) and
 * the transaction COMMITS; only then is the request refused `401 STEP_UP_REQUIRED` (Round 19). Every refusal answers
 * the same, so nobody learns whether a code was right but used. A rolled-back action also rolls back the consumption
 * of the step and of the challenge, so the code can be tried again.
 *
 * What it does NOT check, and every protected action must: the action's permission and the dedicated role's
 * eligibility at this moment (O-21, O-37, W-4), that the actor is not an operator (O-19), and that the target exists.
 * The binding to `auth.userId` and the permission recorded at issue only make a challenge unusable by anyone else.
 */
@Injectable()
export class StepUpVerifier {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: StepUpRepository,
    private readonly totp: TotpChecker,
    private readonly audit: AuditLog,
    private readonly clock: Clock,
  ) {}

  /** Runs `work` after a successful step-up, in the same transaction; refuses `401 STEP_UP_REQUIRED` otherwise. */
  async run<T>(auth: AuthContext, req: StepUpTarget & { challengeId: string; code: string }, work: (t: Tx, proof: StepUpProof) => Promise<T>): Promise<T> {
    const out = await this.tx.inTenant(auth, async (t): Promise<{ refused: StepUpRefusal } | { value: T }> => {
      const v = await this.verify(t, auth, req);
      if (!v.ok) return { refused: v.reason };
      return { value: await work(t, { method: 'totp', step: v.step }) };
    });
    if ('refused' in out) throw unauthenticated('STEP_UP_REQUIRED');
    return out.value;
  }

  /** The check alone, for a caller that manages its own transaction; it must commit a refusal before throwing. */
  async verify(t: Tx, auth: AuthContext, req: StepUpTarget & { challengeId: string; code: string }): Promise<{ ok: true; step: number } | { ok: false; reason: StepUpRefusal }> {
    const p = protectedAction(req.action);
    const c = await this.repo.getForUpdate(t, req.challengeId); // rank 1
    if (!c || !p) return { ok: false, reason: 'NO_CHALLENGE' };
    if (c.actorUserId !== auth.userId || c.action !== p.action || c.stepUpPolicyId !== p.action || c.permission !== p.permission || c.targetType !== req.targetType || c.targetId !== req.targetId)
      return { ok: false, reason: 'BINDING_MISMATCH' };
    const now = new Date(this.clock.now());
    if (c.consumedAt) return { ok: false, reason: 'CONSUMED' };
    if (c.expiresAt.getTime() <= now.getTime()) return { ok: false, reason: 'EXPIRED' };
    if (c.attemptCount >= STEP_UP_LIMITS.attemptsPerChallenge) return { ok: false, reason: 'ATTEMPTS_EXHAUSTED' };
    await this.repo.lockActor(t, auth.userId); // rank 2
    if ((await this.repo.countFailuresSince(t, auth.userId, new Date(now.getTime() - STEP_UP_LIMITS.windowMs))) >= STEP_UP_LIMITS.failuresPerActor) return { ok: false, reason: 'LOCKED_OUT' };
    await this.repo.countAttempt(t, c.id);
    const checked = await this.totp.verifyAndConsume(t, auth.userId, req.code);
    if (!checked.ok) {
      await this.repo.recordFailure(t, { tenantId: auth.tenantId, actorUserId: auth.userId, challengeId: c.id, stepUpPolicyId: c.stepUpPolicyId, occurredAt: now, reasonCode: checked.reason, correlationId: c.correlationId });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'auth.step_up.verification_failed',
        entityType: 'step_up_challenge',
        entityId: c.id,
        data: { action: c.action, reason: checked.reason, attempt: c.attemptCount + 1, policyVersion: c.policyVersion },
      });
      return { ok: false, reason: checked.reason };
    }
    await this.repo.consume(t, c.id, now);
    return { ok: true, step: checked.step };
  }
}
