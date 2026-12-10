import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuditModule } from '../audit/audit.module';
import { OperationsModule } from '../operations/operations.module';
import { OutboxModule } from '../outbox/outbox.module';
import { CredentialCrypto, IdentityRepository, MembersRepository, SessionRepository, TokenIssuer } from './application/ports';
import { SessionIssuer } from './application/session-issuer';
import { TotpChecker } from './application/totp-checker';
import { AuthenticateRequest } from './application/use-cases/authenticate-request';
import { CompleteMfaLogin } from './application/use-cases/complete-mfa-login';
import { Login } from './application/use-cases/login';
import { GrantMemberRole, RevokeMemberRole, RevokeOwnDedicatedRole } from './application/use-cases/dedicated-roles';
import { GetMe, GetMember, GetRole, ListMembers, ListRoles, SetMemberRoles } from './application/use-cases/members';
import { ActivateMfa, BeginMfaEnrollment } from './application/use-cases/mfa-enrollment';
import { Logout, RefreshSession } from './application/use-cases/sessions';
import { NodeCredentialCrypto } from './infrastructure/node-credential-crypto';
import { PgIdentityRepository } from './infrastructure/pg-identity.repository';
import { PgMembersRepository } from './infrastructure/pg-members.repository';
import { PgSessionRepository } from './infrastructure/pg-session.repository';
import { TokenService } from './infrastructure/token.service';
import { AuthController, MeController } from './interface/http/auth.controller';
import { AuthGuard } from './interface/http/auth.guard';
import { MembersController, RolesController } from './interface/http/members.controller';

@Module({
  imports: [AuditModule, OutboxModule, OperationsModule],
  controllers: [AuthController, MeController, MembersController, RolesController],
  providers: [
    { provide: IdentityRepository, useClass: PgIdentityRepository },
    { provide: SessionRepository, useClass: PgSessionRepository },
    { provide: MembersRepository, useClass: PgMembersRepository },
    { provide: TokenIssuer, useClass: TokenService },
    { provide: CredentialCrypto, useClass: NodeCredentialCrypto },
    SessionIssuer,
    TotpChecker,
    AuthenticateRequest,
    Login,
    CompleteMfaLogin,
    BeginMfaEnrollment,
    ActivateMfa,
    RefreshSession,
    Logout,
    GetMe,
    ListMembers,
    GetMember,
    SetMemberRoles,
    GrantMemberRole,
    RevokeMemberRole,
    RevokeOwnDedicatedRole,
    ListRoles,
    GetRole,
    { provide: APP_GUARD, useClass: AuthGuard },
  ],
})
export class IdentityModule {}
