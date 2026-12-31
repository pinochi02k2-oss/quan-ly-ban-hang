import { Body, Controller, Get, Headers, HttpCode, Ip, Param, ParseUUIDPipe, Post, Query, Res, StreamableFile } from '@nestjs/common';
import { ApiProduces, ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { DecideApproval, ReadApproval } from '../../application/approvals';
import { DownloadExportFile, GenerateExportFiles, ListExportFiles } from '../../application/files';
import { ReadExports, RegenerateVersion } from '../../application/versions';
import { ListWaitingOrders, MakeNextVersion } from '../../application/waiting-orders';

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const reason = z.string().trim().min(1).max(500);
/** ORDER_APPROVAL §3.2 step 6: approve all eligible · approve selected (+ reject selected with reasons) · reject the version. */
const decisionBody = z.discriminatedUnion('decision', [
  z.object({ decision: z.literal('APPROVE_ALL'), contentHashSeen: hash }).strict(),
  z
    .object({
      decision: z.literal('APPROVE_SELECTED'),
      contentHashSeen: hash,
      approveItemIds: z.array(z.uuid()).min(1).max(5000),
      rejectItems: z.array(z.object({ itemId: z.uuid(), reason }).strict()).max(5000).default([]),
    })
    .strict(),
  z.object({ decision: z.literal('REJECT_VERSION'), contentHashSeen: hash, reason }).strict(),
]);
const exampleDecision = { decision: 'APPROVE_ALL', contentHashSeen: 'c'.repeat(64) };

const STATUSES = ['GENERATED', 'PENDING_APPROVAL', 'APPROVED', 'PARTIALLY_APPROVED', 'REJECTED', 'SUBMITTING', 'SUBMITTED', 'PARTIALLY_SUBMITTED', 'STALE', 'SUPERSEDED'] as const;
const inboxQuery = z.object({ status: z.string().optional() }).transform((q, ctx) => {
  if (!q.status) return null;
  const list = q.status.split(',');
  const bad = list.filter((s) => !(STATUSES as readonly string[]).includes(s));
  if (bad.length > 0) ctx.addIssue({ code: 'custom', message: `unknown status ${bad.join(', ')}`, path: ['status'] });
  return list as (typeof STATUSES)[number][];
});

const XLSX = 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet';

@ApiTags('exports')
@ApiProblems(400, 401, 403, 404)
@Controller()
export class ExportsController {
  constructor(
    private readonly read: ReadExports,
    private readonly regenerate: RegenerateVersion,
    private readonly generateFiles: GenerateExportFiles,
    private readonly listFiles: ListExportFiles,
    private readonly download: DownloadExportFile,
    private readonly decide: DecideApproval,
    private readonly readApproval: ReadApproval,
    private readonly waitingOrders: ListWaitingOrders,
    private readonly makeNext: MakeNextVersion,
  ) {}

  /** Approval inbox (ORDER_APPROVAL §8): `?status=PENDING_APPROVAL,STALE` filters by the current version's status. */
  @Get('export-batches')
  @TenantCollection()
  @RequirePermission('batches.read')
  async inbox(@Auth() auth: AuthContext, @Query() query: unknown) {
    return { items: await this.read.inbox(auth, parseInput(inboxQuery, query)) };
  }

  @Get('livestreams/:id/export-batches')
  @TenantResource('livestream')
  @RequirePermission('batches.read')
  async batches(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.read.batches(auth, id) };
  }

  /**
   * Orders of the last 60 days that wait for a next version, in livestreams that have had one and have none open. `ready` could be sent;
   * `unfinished` are new ones that cannot, with what they lack.
   */
  @Get('waiting-orders')
  @TenantCollection()
  @RequirePermission('orders.read')
  async waiting(@Auth() auth: AuthContext) {
    return { items: await this.waitingOrders.execute(auth) };
  }

  /**
   * The next version of such a livestream, for the orders that wait. It consolidates the livestream, which also shares the stock again among
   * its drafts; the version is there a moment later. 409 LIVESTREAM_NOT_ENDED, NO_ORDERS_WAITING, VERSION_IN_THE_MAKING.
   */
  @Post('livestreams/:id/next-version')
  @HttpCode(200)
  @ApiProblems(400, 401, 403, 404, 409)
  @TenantResource('livestream')
  @RequirePermission('batches.generate')
  nextVersion(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.makeNext.execute(auth, id);
  }

  @Get('export-batches/:id')
  @TenantResource('export_batch')
  @RequirePermission('batches.read')
  batch(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.batch(auth, id);
  }

  /** Generates the next version from live data and supersedes the current one. */
  @Post('export-batches/:id/regenerate')
  @HttpCode(200)
  @TenantResource('export_batch')
  @RequirePermission('batches.generate')
  regen(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.regenerate.execute(auth, id);
  }

  /** The frozen snapshot: items (with decrypted rows), money and exception codes, plus status history. */
  @Get('export-versions/:id')
  @TenantResource('export_version')
  @RequirePermission('batches.read')
  version(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.version(auth, id);
  }

  /** Whether the stored content hash still matches a fresh recomputation from live data (V-5). */
  @Get('export-versions/:id/freshness')
  @TenantResource('export_version')
  @RequirePermission('batches.read')
  freshness(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.freshness(auth, id);
  }

  /** File A (shop summary) and File B (one per carrier template) of a version, with their checksums. */
  @Get('export-versions/:id/files')
  @TenantResource('export_version')
  @RequirePermission('batches.read')
  async files(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.listFiles.execute(auth, id) };
  }

  /** Generates the files of a live version if the consumer has not (idempotent; returns the existing files otherwise). */
  @Post('export-versions/:id/files')
  @HttpCode(200)
  @TenantResource('export_version')
  @RequirePermission('batches.generate')
  generate(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.generateFiles.execute({ tenantId: auth.tenantId, userId: auth.userId }, id);
  }

  /** The exact stored bytes; the checksum is re-verified and the download audited. */
  @Get('export-files/:id/download')
  @ApiProduces(XLSX)
  @TenantResource('export_file')
  @RequirePermission('batches.read')
  async downloadFile(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const d = await this.download.execute(auth, id);
    res.setHeader('X-Content-SHA256', d.sha256);
    res.setHeader('Cache-Control', 'no-store');
    return new StreamableFile(d.bytes, { type: XLSX, disposition: `attachment; filename="${d.filename}"`, length: d.bytes.length });
  }

  /** The approval request, the decision with its items, and whether it was invalidated (§5–§6). */
  @Get('export-versions/:id/approval')
  @TenantResource('export_version')
  @RequirePermission('batches.read')
  approval(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.readApproval.execute(auth, id);
  }

  /**
   * A manager's decision on this exact version (V-1..V-9). 403 FORBIDDEN / SOD_VIOLATION, 409
   * VERSION_NOT_CURRENT / STALE_VERSION / ITEM_NOT_ELIGIBLE / FILES_MISSING / IDEMPOTENCY_CONFLICT, 400 UNKNOWN_ITEM.
   */
  @Post('export-versions/:id/approval-decisions')
  @Idempotent()
  @ApiZodBody(decisionBody)
  @TenantResource('export_version', { exampleBody: exampleDecision, exampleHeaders: { 'Idempotency-Key': 'xt-probe-approval' } })
  @RequirePermission('batches.approve')
  decideVersion(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Ip() ip: string,
    @Headers('user-agent') userAgent: string | undefined,
    @Headers('idempotency-key') idempotencyKey: string,
  ) {
    return this.decide.execute(auth, id, parseInput(decisionBody, body), { ip: ip || null, userAgent: userAgent ?? null, idempotencyKey });
  }
}
