import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, TenantCreate } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { IssueStepUpChallenge } from '../../application/use-cases/step-up';

const challengeBody = z.object({ action: z.string().min(1).max(60), targetType: z.string().min(1).max(40), targetId: z.uuid() });

@ApiTags('auth')
@ApiProblems(400, 401, 403, 409, 429)
@Controller('step-up')
export class StepUpController {
  constructor(private readonly issue: IssueStepUpChallenge) {}

  /**
   * First request of a step-up (ADR-016 §3.4, O-22): a challenge for one protected action on one target, for the
   * caller, who holds the action's permission and has TOTP enabled. The second request is the protected action itself,
   * carrying `challengeId` and the TOTP code (none is built yet; R-13).
   */
  @Post('challenges')
  @HttpCode(201)
  @ApiZodBody(challengeBody)
  @TenantCreate()
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.issue.execute(auth, parseInput(challengeBody, body));
  }
}
