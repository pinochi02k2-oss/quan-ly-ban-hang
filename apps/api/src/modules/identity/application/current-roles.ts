import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import type { Tx } from '../../../shared/application/transaction';
import { MembersRepository } from './ports';

/** The roles of the acting person, for a decision that depends on them (ADR-016 §3.6, Z-1 and W-4). */
@Injectable()
export class CurrentRoles {
  constructor(private readonly members: MembersRepository) {}

  /**
   * Their role codes, which stay as they are until this transaction ends: a grant or a revocation waits. Before every other lock of the
   * transaction (Round 27, rank 3). The caller has refused an operator, who is no member of the shop.
   */
  async hold(tx: Tx, auth: AuthContext): Promise<string[]> {
    await this.members.holdRoles(tx, auth.tenantId);
    return this.members.roleCodesOf(tx, auth.membershipId);
  }
}
