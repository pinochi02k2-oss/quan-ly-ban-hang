import { Injectable } from '@nestjs/common';
import { forbidden } from '../../../shared/application/errors';
import type { Tx } from '../../../shared/application/transaction';
import { isPermission, type Permission } from '../../../shared/domain/permissions';
import { OperatorAccess } from '../../operations/application/ports';
import { IdentityRepository } from './ports';

export interface ActorRights {
  kind: 'user' | 'operator';
  /** The assignment of an operator; null for a member of the shop. */
  assignmentId: string | null;
  permissions: ReadonlySet<Permission>;
}

/**
 * The rights a person has in one shop, for a command that names its actor instead of a login (ADR-022 WO-5). The same
 * rules as `AuthenticateRequest`: an active member with the permissions of their roles, otherwise a platform operator with a
 * valid assignment and authorization (ADR-005); two-factor login is required where the API requires it (D-6).
 * It proves what the named person may do, not that this person runs the command.
 */
@Injectable()
export class ResolveActorRights {
  constructor(
    private readonly identity: IdentityRepository,
    private readonly operators: OperatorAccess,
  ) {}

  /** `tx` must be a transaction of the shop with this user as `userId`. */
  async inShop(tx: Tx, p: { tenantId: string; userId: string }): Promise<ActorRights> {
    const membershipId = await this.identity.findMembershipOf(tx, p.userId);
    const state = membershipId ? await this.identity.loadRequestState(tx, membershipId, p.userId) : undefined;
    if (state?.membershipStatus === 'active' && state.tenantStatus === 'active' && state.userStatus === 'active') {
      if (state.privileged && !state.totpEnabled) throw forbidden('MFA_ENROLLMENT_REQUIRED');
      return { kind: 'user', assignmentId: null, permissions: new Set(state.permissions) };
    }
    const grant = await this.operators.resolveCurrentUser(tx, p.tenantId);
    if (!grant || grant.userStatus !== 'active') throw forbidden('ACTOR_NOT_AUTHORIZED');
    if (!grant.totpEnabled) throw forbidden('MFA_ENROLLMENT_REQUIRED');
    return { kind: 'operator', assignmentId: grant.assignmentId, permissions: new Set(grant.permissions.filter(isPermission)) };
  }
}
