import { Module } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { AuditModule } from '../audit/audit.module';
import { OperationsModule } from '../operations/operations.module';
import { OutboxModule } from '../outbox/outbox.module';
import { CredentialCrypto, IdentityRepository, MembersRepository, SessionRepository, StepUpRepository, TokenIssuer } from './application/ports';
import { ResolveActorRights } from './application/actor-rights';
import { CurrentRoles } from './application/current-roles';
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
import { PgStepUpRepository } from './infrastructure/pg-step-up.repository';
import { IssueStepUpChallenge, StepUpVerifier } from './application/use-cases/step-up';
import { StepUpController } from './interface/http/step-up.controller';
import { PgSessionRepository } from './infrastructure/pg-session.repository';
import { TokenService } from './infrastructure/token.service';
import { AuthController, MeController } from './interface/http/auth.controller';
import { AuthGuard } from './interface/http/auth.guard';
import { MembersController, RolesController } from './interface/http/members.controller';

@Module({
  imports: [AuditModule, OutboxModule, OperationsModule],
  controllers: [AuthController, MeController, MembersController, RolesController, StepUpController],
  providers: [
    { provide: IdentityRepository, useClass: PgIdentityRepository },
    { provide: SessionRepository, useClass: PgSessionRepository },
    { provide: MembersRepository, useClass: PgMembersRepository },
    { provide: StepUpRepository, useClass: PgStepUpRepository },
    IssueStepUpChallenge,
    StepUpVerifier,
    { provide: TokenIssuer, useClass: TokenService },
    { provide: CredentialCrypto, useClass: NodeCredentialCrypto },
    SessionIssuer,
    ResolveActorRights,
    CurrentRoles,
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
  // The step-up of the protected actions that live in other modules (the File B start, 11.B.6b).
  // The rights of a named actor, for the replay command (11.H.2b).
  // The roles of the moment, for the decision about a change of a sent order (step E1 of 11.E).
  exports: [StepUpVerifier, ResolveActorRights, CurrentRoles],
})
export class IdentityModule {}
