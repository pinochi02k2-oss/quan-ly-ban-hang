import { Body, Controller, Get, HttpCode, Post, Req } from '@nestjs/common';
import type { Request } from 'express';
import { z } from 'zod';
import { ApiTags } from '@nestjs/swagger';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, MfaEnrollmentAllowed, Public, SelfScoped } from '../../../../shared/interface/decorators';
import { RateLimit } from '../../../../shared/interface/rate-limit.guard';
import { parseInput } from '../../../../shared/interface/validation';
import { VisitorAddress } from '../../../../shared/interface/visitor-address';
import { CompleteMfaLogin } from '../../application/use-cases/complete-mfa-login';
import { RevokeOwnDedicatedRole } from '../../application/use-cases/dedicated-roles';
import { dedicatedRoleBody } from './role-schemas';
import { Login } from '../../application/use-cases/login';
import { GetMe } from '../../application/use-cases/members';
import { ActivateMfa, BeginMfaEnrollment } from '../../application/use-cases/mfa-enrollment';
import { Logout, RefreshSession } from '../../application/use-cases/sessions';

const loginBody = z.object({
  email: z.string().email().max(320),
  password: z.string().min(1).max(1024),
  tenant: z.string().min(1).max(63),
});
const mfaBody = z.object({ mfaToken: z.string().min(1), code: z.string().regex(/^\d{6}$/) });
const codeBody = z.object({ code: z.string().regex(/^\d{6}$/) });
const refreshBody = z.object({ refreshToken: z.string().min(1).max(200) });

@ApiTags('auth')
@ApiProblems(400, 401, 403, 409, 429)
@Controller('auth')
export class AuthController {
  constructor(
    private readonly loginUseCase: Login,
    private readonly completeMfa: CompleteMfaLogin,
    private readonly refreshSession: RefreshSession,
    private readonly beginEnrollment: BeginMfaEnrollment,
    private readonly activateMfa: ActivateMfa,
    private readonly logoutUseCase: Logout,
    private readonly visitors: VisitorAddress,
  ) {}

  @Post('login')
  @ApiZodBody(loginBody)
  @HttpCode(200)
  @Public()
  login(@Body() body: unknown, @Req() req: Request) {
    const b = parseInput(loginBody, body);
    return this.loginUseCase.execute(b.email, b.password, b.tenant, this.visitors.counterOf(req));
  }

  @Post('login/mfa')
  @RateLimit(30, 60)
  @ApiZodBody(mfaBody)
  @HttpCode(200)
  @Public()
  loginMfa(@Body() body: unknown) {
    const b = parseInput(mfaBody, body);
    return this.completeMfa.execute(b.mfaToken, b.code);
  }

  @Post('refresh')
  @RateLimit(60, 60)
  @ApiZodBody(refreshBody)
  @HttpCode(200)
  @Public()
  refresh(@Body() body: unknown) {
    return this.refreshSession.execute(parseInput(refreshBody, body).refreshToken);
  }

  @Post('mfa/enroll')
  @HttpCode(200)
  @SelfScoped()
  @MfaEnrollmentAllowed()
  enroll(@Auth() auth: AuthContext) {
    return this.beginEnrollment.execute(auth);
  }

  @Post('mfa/activate')
  @ApiZodBody(codeBody)
  @HttpCode(200)
  @SelfScoped()
  @MfaEnrollmentAllowed()
  activate(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.activateMfa.execute(auth, parseInput(codeBody, body).code);
  }

  @Post('logout')
  @HttpCode(204)
  @SelfScoped()
  @MfaEnrollmentAllowed()
  logout(@Auth() auth: AuthContext) {
    return this.logoutUseCase.execute(auth);
  }
}

@ApiTags('auth')
@ApiProblems(401, 403)
@Controller('me')
export class MeController {
  constructor(
    private readonly getMe: GetMe,
    private readonly revokeOwnDedicatedRole: RevokeOwnDedicatedRole,
  ) {}

  @Get()
  @SelfScoped()
  @MfaEnrollmentAllowed()
  me(@Auth() auth: AuthContext) {
    return this.getMe.execute(auth);
  }

  /**
   * Gives up one of the caller's own dedicated roles (ADR-016 O-33, O-35, O-38, Y-4). Takes no member id, needs no
   * permission and no step-up, and is the only business route a restricted token (TOTP not enrolled) may call.
   */
  @Post('dedicated-roles/revoke')
  @HttpCode(200)
  @ApiProblems(400, 404)
  @ApiZodBody(dedicatedRoleBody)
  @SelfScoped()
  @MfaEnrollmentAllowed()
  revokeOwnRole(@Auth() auth: AuthContext, @Body() body: unknown) {
    const b = parseInput(dedicatedRoleBody, body);
    return this.revokeOwnDedicatedRole.execute(auth, b.role, b.reason);
  }
}
