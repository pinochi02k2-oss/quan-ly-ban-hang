import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Req, Res, type RawBodyRequest } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Request, Response } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { invalid } from '../../../../shared/application/errors';
import { Auth, Public, RequirePermission, TenantCollection, TenantCreate, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { RateLimit } from '../../../../shared/interface/rate-limit.guard';
import { parseInput } from '../../../../shared/interface/validation';
import { ConnectSocialAccount, DisconnectSocialAccount, IngestWebhook, ListSocialAccounts } from '../../application/use-cases';

const connectBody = z.object({
  platform: z.enum(['FACEBOOK_PAGE', 'TIKTOK_SHOP', 'MANUAL']),
  externalId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/),
  displayName: z.string().trim().min(1).max(200),
  /** Required to be true for FACEBOOK_PAGE / TIKTOK_SHOP until the integration is sandbox-verified. */
  simulated: z.boolean().default(false),
  /** Write-only. Never returned by any endpoint. */
  webhookSecret: z.string().min(16).max(200).nullable().default(null),
});

@ApiTags('integrations')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class SocialAccountsController {
  constructor(
    private readonly connect: ConnectSocialAccount,
    private readonly listAccounts: ListSocialAccounts,
    private readonly disconnectAccount: DisconnectSocialAccount,
  ) {}

  @Get('social-accounts')
  @TenantCollection()
  @RequirePermission('integrations.manage')
  async list(@Auth() auth: AuthContext) {
    return { items: await this.listAccounts.execute(auth) };
  }

  /** 409 INTEGRATION_NOT_VERIFIED for a real (non-simulated) platform account; 409 SOCIAL_ACCOUNT_UNAVAILABLE if already connected. */
  @Post('social-accounts')
  @ApiZodBody(connectBody)
  @TenantCreate()
  @RequirePermission('integrations.manage')
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.connect.execute(auth, parseInput(connectBody, body));
  }

  @Post('social-accounts/:id/disconnect')
  @HttpCode(200)
  @TenantResource('social_account')
  @RequirePermission('integrations.manage')
  disconnect(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.disconnectAccount.execute(auth, id);
  }
}

@ApiTags('webhooks')
@ApiProblems(400, 401, 404, 429)
@Controller()
export class WebhooksController {
  constructor(private readonly ingest: IngestWebhook) {}

  /**
   * Signed provider callbacks. 200 accepted/duplicate (stored once per provider event), 202 ignored
   * (unknown or disconnected account), 401 bad signature or outside the 5-minute replay window.
   */
  @Post('webhooks/:provider')
  @Public()
  // NFR-2 / LOAD-01: a platform delivers every shop's comments from a few IPs, so the per-IP ceiling must sit
  // well above 50 comments/s per shop. 600/min (10/s) refused real load; 12,000/min (200/s) per source IP.
  // Webhooks are authenticated by signature, so this limit only bounds abuse cost.
  @RateLimit(12_000, 60)
  @HttpCode(200)
  async receive(@Param('provider') provider: string, @Req() req: RawBodyRequest<Request>, @Res({ passthrough: true }) res: Response) {
    if (!/^[a-z0-9_]{1,40}$/.test(provider)) throw invalid('UNKNOWN_PROVIDER');
    if (!req.rawBody) throw invalid('MALFORMED_WEBHOOK');
    const outcome = await this.ingest.execute(provider, req.rawBody, req.headers);
    if (outcome.status === 'ignored') res.status(202);
    return outcome;
  }
}
