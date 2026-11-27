import { Body, Controller, Get, HttpCode, Post } from '@nestjs/common';
import { z } from 'zod';
import { Auth, MfaEnrollmentAllowed, Public, SelfScoped } from '../common/decorators';
import { parseInput } from '../common/validation';
import { Db } from '../db/db.service';
import type { AuthContext } from './auth-context';
import { AuthService } from './auth.service';

const loginBody = z.object({
  email: z.string().email().max(320),
  password: z.string().min(1).max(1024),
  tenant: z.string().min(1).max(63),
});
const mfaBody = z.object({ mfaToken: z.string().min(1), code: z.string().regex(/^\d{6}$/) });
const codeBody = z.object({ code: z.string().regex(/^\d{6}$/) });
const refreshBody = z.object({ refreshToken: z.string().min(1).max(200) });

@Controller('auth')
export class AuthController {
  constructor(private readonly auth: AuthService) {}

  @Post('login')
  @HttpCode(200)
  @Public()
  login(@Body() body: unknown) {
    const b = parseInput(loginBody, body);
    return this.auth.login(b.email, b.password, b.tenant);
  }

  @Post('login/mfa')
  @HttpCode(200)
  @Public()
  loginMfa(@Body() body: unknown) {
    const b = parseInput(mfaBody, body);
    return this.auth.completeMfa(b.mfaToken, b.code);
  }

  @Post('refresh')
  @HttpCode(200)
  @Public()
  refresh(@Body() body: unknown) {
    return this.auth.refresh(parseInput(refreshBody, body).refreshToken);
  }

  @Post('mfa/enroll')
  @HttpCode(200)
  @SelfScoped()
  @MfaEnrollmentAllowed()
  enroll(@Auth() auth: AuthContext) {
    return this.auth.beginEnrollment(auth);
  }

  @Post('mfa/activate')
  @HttpCode(200)
  @SelfScoped()
  @MfaEnrollmentAllowed()
  activate(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.auth.activateEnrollment(auth, parseInput(codeBody, body).code);
  }

  @Post('logout')
  @HttpCode(204)
  @SelfScoped()
  @MfaEnrollmentAllowed()
  async logout(@Auth() auth: AuthContext) {
    await this.auth.logout(auth);
  }
}

@Controller('me')
export class MeController {
  constructor(private readonly db: Db) {}

  @Get()
  @SelfScoped()
  @MfaEnrollmentAllowed()
  me(@Auth() auth: AuthContext) {
    return this.db.withTenant(auth, async (tx) => {
      const { rows } = await tx.query(
        `SELECT u.id AS "userId", u.email, u.display_name AS "displayName", u.totp_enabled AS "totpEnabled",
                t.id AS "tenantId", t.slug AS "tenantSlug", t.name AS "tenantName"
           FROM users u, tenants t WHERE u.id = $1 AND t.id = $2`,
        [auth.userId, auth.tenantId],
      );
      return { ...rows[0], membershipId: auth.membershipId, scope: auth.scope, permissions: [...auth.permissions].sort() };
    });
  }
}
