import { randomUUID } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { SessionRepository, TokenIssuer, type SessionIds } from './ports';

export interface Session {
  status: 'ok';
  accessToken: string;
  refreshToken: string;
  expiresIn: number;
}

/** Issues a full session (access + refresh token) inside the caller's tenant transaction. */
@Injectable()
export class SessionIssuer {
  constructor(
    private readonly sessions: SessionRepository,
    private readonly tokens: TokenIssuer,
    private readonly audit: AuditLog,
  ) {}

  async start(tx: Tx, ids: SessionIds, method: 'password' | 'password+totp'): Promise<Session> {
    const refresh = this.tokens.newRefreshToken();
    await this.sessions.create(tx, {
      tenantId: ids.tenantId,
      userId: ids.userId,
      familyId: randomUUID(),
      tokenHash: refresh.hash,
      ttlSeconds: this.tokens.refreshTtlSeconds,
    });
    await this.audit.record(tx, {
      tenantId: ids.tenantId,
      actorUserId: ids.userId,
      action: 'auth.login.succeeded',
      entityType: 'membership',
      entityId: ids.membershipId,
      data: { method },
    });
    return {
      status: 'ok',
      accessToken: this.tokens.issueAccess({ ...ids, scope: 'full' }),
      refreshToken: refresh.token,
      expiresIn: this.tokens.accessTtlSeconds,
    };
  }
}
