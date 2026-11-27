import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { TransactionRunner } from '../../../../shared/application/transaction';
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

@Injectable()
export class VerifyAuditChain {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext): Promise<AuditChainStatus> {
    return this.tx.inTenant(auth, (t) => this.audit.verifyCurrentTenant(t));
  }
}
