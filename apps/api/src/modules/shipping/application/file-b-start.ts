import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { AppError, conflict, forbidden, notFound } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { R13Switch } from '../../exports/application/r13-switch';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { StepUpVerifier } from '../../identity/application/use-cases/step-up';
import { clientOrderCode } from '../domain/carrier';
import { starterRoleRefusal, type FileBStartRefusal } from '../domain/file-b-start';
import { FileBStartRepository } from './file-b-start-ports';
import { CarrierResultRepository, ChangeRequestOpenError, OrderAlreadySubmittedError, OrderHoldOpenError, ShippingAccountRepository } from './ports';
import { ImportBlockRepository } from './result-import-ports';

export interface FileBStartInput {
  challengeId: string;
  code: string;
  shippingAccountId: string;
}

export interface FileBStarted {
  versionId: string;
  submissionChannel: 'FILE_B';
  status: 'SUBMITTING';
  carrierCode: string;
  placeholders: number;
}

/** The status of each refusal of the starter: a rule about who acts is 403; a state that no person can fix now is 409. */
const REFUSAL_STATUS: Record<FileBStartRefusal, 'forbidden' | 'conflict'> = {
  OPERATOR_NOT_ALLOWED: 'forbidden',
  IDENTITY_UNVERIFIED: 'forbidden',
  FILE_B_NOT_ELIGIBLE: 'forbidden',
  ROLE_CONFLICT: 'conflict',
  SEPARATION_OF_DUTIES: 'forbidden',
  NO_ELIGIBLE_SUBMITTER: 'conflict',
};

/** Thrown inside the action's transaction so that it rolls back (the TOTP step is not consumed); audited after. */
class StarterRefused extends Error {
  constructor(
    readonly reason: FileBStartRefusal,
    readonly detail: Record<string, unknown> = {},
  ) {
    super(reason);
  }
}

/**
 * Starts a manual File B submission of an export version (ADR-016 §3.3 O-11, §3.4; R-13 MP1 + MP2; Phase 11 step
 * 11.B.6b). Only while the R-13 switch is on (O-30). One transaction, in the lock order of Round 27:
 * 1. the step-up (challenge row, then the user's row; O-18, O-22, O-28): a wrong code commits its failure, then 401;
 * 2. the tenant role lock, shared (O-21): a grant or revocation is seen or waits (ONE-34);
 * 3. the shop's service-authorization lock, shared (11.B.5 key): no start while an effective `shipments.dispatch`
 *    delegation exists (founder decision 11.B.6 Q4, O-40); an active operator assignment of the same user refuses (O-39);
 * 4. the starter's roles (O-37, O-34): the File B role, no other carrier role, a base role;
 * 5. the batch, then the version (ONE-48), the version's state, then the separation of duties against the version's
 *    creator and every decider of the batch (O-41, O-43 … O-45), no waiver; `NO_ELIGIBLE_SUBMITTER` when nobody else
 *    could start either (founder decision 11.B.6b Q2);
 * 6. the money policies and the orders, and the freshness of the version (NR-5, OD-6: `STALE_VERSION`);
 * 7. no order with a live carrier row anywhere (founder decision 11.B.6 Q5: the whole start is refused);
 * 8. version → SUBMITTING, channel FILE_B, one MANUAL_SUBMITTING placeholder per approved item, audit last.
 * A refusal of steps 2–5 rolls everything back (no channel, no placeholder, the step not consumed) and is audited as
 * `carrier.file_b_start_refused` in its own transaction. Downloading File B never gets here (ONE-17, ONE-20).
 */
@Injectable()
export class StartFileBSubmission {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly stepUp: StepUpVerifier,
    private readonly gate: SubmissionGate,
    private readonly r13: R13Switch,
    private readonly block: ImportBlockRepository,
    private readonly repo: FileBStartRepository,
    private readonly results: CarrierResultRepository,
    private readonly accounts: ShippingAccountRepository,
    private readonly audit: AuditLog,
  ) {}

  async execute(auth: AuthContext, versionId: string, input: FileBStartInput): Promise<FileBStarted> {
    if (!auth.permissions.has('batches.submit_file_b')) throw forbidden();
    // O-30: the switch stays off until every gate row is green; nothing is written while it is off. A version that does
    // not exist here (another shop's included, RLS) is 404 first, so the answer leaks nothing.
    if (!this.r13.on) {
      if (!(await this.tx.inTenant(auth, (t) => this.gate.versionExists(t, versionId)))) throw notFound();
      throw conflict('FILE_B_START_NOT_ENABLED');
    }
    // O-19: an operator never starts File B, whatever was delegated to it.
    if (auth.actor.kind === 'operator') return this.refuse(auth, versionId, new StarterRefused('OPERATOR_NOT_ALLOWED'));
    try {
      return await this.stepUp.run(auth, { action: 'file_b_start', targetType: 'export_version', targetId: versionId, challengeId: input.challengeId, code: input.code }, async (t, proof) => {
        await this.repo.lockRolesShared(t, auth.tenantId);
        await this.block.lockAuthorizationsShared(t, auth.tenantId);
        const assignment = await this.block.activeOperatorAssignment(t, auth.userId);
        if (assignment) throw new StarterRefused('OPERATOR_NOT_ALLOWED', { assignmentId: assignment });
        if (await this.block.effectiveDispatchAuthorization(t)) throw new StarterRefused('IDENTITY_UNVERIFIED');
        const roleRefusal = starterRoleRefusal(await this.repo.rolesOf(t, auth.membershipId));
        if (roleRefusal) throw new StarterRefused(roleRefusal);

        const locked = await this.gate.lockFileBTarget(t, versionId);
        if (!locked.ok) throw locked.refusal === 'NOT_FOUND' ? notFound() : conflict(locked.refusal);
        const target = locked.target;
        const sod = await this.repo.starterRefusal(t, auth.tenantId, versionId, auth.userId);
        if (sod) {
          const other = await this.repo.anotherEligibleStarter(t, auth.tenantId, versionId, auth.userId);
          throw new StarterRefused(other ? 'SEPARATION_OF_DUTIES' : 'NO_ELIGIBLE_SUBMITTER', { rule: sod.slice(0, 4) });
        }

        const account = await this.accounts.get(t, input.shippingAccountId);
        if (!account || account.status !== 'active') throw conflict('SHIPPING_ACCOUNT_UNAVAILABLE');
        if (target.isSimulated && !account.isSimulated) throw conflict('SIMULATED_DATA_TO_REAL_CARRIER');

        const actor = { tenantId: auth.tenantId, userId: auth.userId };
        const stale = await this.gate.checkFileBFresh(t, actor, target);
        if (stale) throw conflict(stale);
        const live = await this.repo.liveRowsOfOrders(t, target.items.map((i) => i.orderId));
        if (live.length > 0) throw conflict('ORDER_ALREADY_SUBMITTED', { orders: live.map((l) => ({ orderId: l.orderId, resultId: l.resultId, versionId: l.versionId, source: l.source, status: l.status })) });
        await this.gate.markFileBStarted(t, actor, target);

        for (const i of target.items) {
          await this.results.insertPlaceholder(t, {
            tenantId: auth.tenantId,
            approvalItemId: i.approvalItemId,
            decisionId: target.decisionId,
            versionId,
            exportItemId: i.exportItemId,
            orderId: i.orderId,
            carrierCode: account.carrierCode,
            clientOrderCode: clientOrderCode(auth.tenantId, i.exportItemId),
            codSent: i.finalCod,
            isSimulated: target.isSimulated,
            createdBy: auth.userId,
          });
        }
        await this.audit.record(t, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'carrier.file_b_started',
          entityType: 'export_version',
          entityId: versionId,
          data: { batchId: target.batchId, decisionId: target.decisionId, shippingAccountId: account.id, carrierCode: account.carrierCode, placeholders: target.items.length, simulated: target.isSimulated, stepUp: proof },
        });
        return { versionId, submissionChannel: 'FILE_B' as const, status: 'SUBMITTING' as const, carrierCode: account.carrierCode, placeholders: target.items.length };
      });
    } catch (e) {
      if (e instanceof StarterRefused) return this.refuse(auth, versionId, e);
      // An API row of one of the orders committed between the check and the insert: the index refused it (Q5).
      if (e instanceof OrderAlreadySubmittedError) throw conflict('ORDER_ALREADY_SUBMITTED', { orderId: e.orderId });
      // The hold of an order is OPEN (12c, HD-3): the trigger refused the placeholder; nothing was recorded.
      if (e instanceof OrderHoldOpenError) throw conflict('ORDER_HOLD_OPEN', { orderId: e.orderId });
      if (e instanceof ChangeRequestOpenError) throw conflict('CHANGE_REQUEST_OPEN', { orderId: e.orderId }); // 11.E-B8, likewise
      throw e;
    }
  }

  /** The refusal is audited in its own transaction (the action's transaction wrote nothing), then thrown. */
  private async refuse(auth: AuthContext, versionId: string, r: StarterRefused): Promise<never> {
    await this.tx.inTenant(auth, (t) =>
      this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'carrier.file_b_start_refused',
        entityType: 'export_version',
        entityId: versionId,
        data: { reason: r.reason, actorKind: auth.actor.kind, ...r.detail },
      }),
    );
    throw REFUSAL_STATUS[r.reason] === 'forbidden' ? forbidden(r.reason) : new AppError('CONFLICT', r.reason);
  }
}
