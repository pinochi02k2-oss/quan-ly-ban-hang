import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { DispatchVersion, ReadSubmissions } from '../../application/dispatch';
import { ImportCarrierResults, ListResultImports } from '../../application/result-import';
import { StartFileBSubmission } from '../../application/file-b-start';

const dispatchBody = z.object({ shippingAccountId: z.uuid() }).strict();
const fileBStartBody = z
  .object({
    /** The step-up challenge issued for `file_b_start` on this version (POST /step-up/challenges). */
    challengeId: z.uuid(),
    /** The TOTP code; checked on the server, never stored or logged. */
    code: z.string().regex(/^\d{6}$/),
    /** The shop's active account of the carrier whose portal receives File B. */
    shippingAccountId: z.uuid(),
  })
  .strict();
const importBody = z
  .object({
    /** The carrier whose portal produced the file (it does not need an account here). */
    carrierCode: z.string().regex(/^[A-Z0-9_]{2,20}$/),
    filename: z.string().trim().min(1).max(200),
    /** The file content as text (CSV UTF-8, header row first). */
    csv: z.string().min(1).max(2_000_000),
  })
  .strict();

@ApiTags('shipping')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class DispatchController {
  constructor(
    private readonly dispatch: DispatchVersion,
    private readonly read: ReadSubmissions,
    private readonly importResults: ImportCarrierResults,
    private readonly listImports: ListResultImports,
    private readonly fileBStart: StartFileBSubmission,
  ) {}

  /**
   * Records that a person starts a manual File B submission of this version (ADR-016 §3.4, R-13): step-up TOTP, the
   * dedicated role, separation of duties; the version becomes SUBMITTING with channel FILE_B and one placeholder per
   * approved item. 401 STEP_UP_REQUIRED; 403 FILE_B_NOT_ELIGIBLE / SEPARATION_OF_DUTIES / OPERATOR_NOT_ALLOWED /
   * IDENTITY_UNVERIFIED; 409 FILE_B_START_NOT_ENABLED / ROLE_CONFLICT / NO_ELIGIBLE_SUBMITTER / STALE_VERSION /
   * ORDER_ALREADY_SUBMITTED / VERSION_NOT_CURRENT / NOT_APPROVED / APPROVAL_INVALIDATED / VERSION_CHANNEL_API /
   * VERSION_NOT_DISPATCHABLE / SHIPPING_ACCOUNT_UNAVAILABLE / SIMULATED_DATA_TO_REAL_CARRIER.
   */
  @Post('export-versions/:id/file-b-start')
  @HttpCode(201)
  @Idempotent()
  @ApiZodBody(fileBStartBody)
  @TenantResource('export_version', {
    exampleBody: { challengeId: '00000000-0000-4000-8000-000000000000', code: '000000', shippingAccountId: '00000000-0000-4000-8000-000000000000' },
    exampleHeaders: { 'Idempotency-Key': 'xt-probe-file-b-start' },
  })
  @RequirePermission('batches.submit_file_b')
  startFileB(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.fileBStart.execute(auth, id, parseInput(fileBStartBody, body));
  }

  /**
   * Submits every approved item of this version to the carrier of the shipping account (one queued job per
   * item). 409 VERSION_NOT_CURRENT / NOT_APPROVED / APPROVAL_INVALIDATED / VERSION_NOT_DISPATCHABLE /
   * SHIPPING_ACCOUNT_UNAVAILABLE / SIMULATED_DATA_TO_REAL_CARRIER.
   */
  @Post('export-versions/:id/dispatch')
  @HttpCode(202)
  @Idempotent()
  @ApiZodBody(dispatchBody)
  @TenantResource('export_version', { exampleBody: { shippingAccountId: '00000000-0000-4000-8000-000000000000' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-dispatch' } })
  @RequirePermission('shipments.dispatch')
  start(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.dispatch.initial(auth, id, parseInput(dispatchBody, body).shippingAccountId);
  }

  /**
   * Retries only the items whose submission failed retryably or is unresolved (APR-06). 409 NOTHING_TO_DISPATCH.
   * 409 VERSION_NOT_CURRENT or APPROVAL_INVALIDATED sends nothing, but closes the failed items that are not at the carrier (O-08).
   */
  @Post('export-versions/:id/dispatch/retry-failed')
  @HttpCode(202)
  @Idempotent()
  @TenantResource('export_version', { exampleHeaders: { 'Idempotency-Key': 'xt-probe-retry' } })
  @RequirePermission('shipments.dispatch')
  retry(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.dispatch.retryFailed(auth, id);
  }

  /** Dispatch rounds with their items, and the submission record (status, waybill, COD sent / accepted) per item. */
  @Get('export-versions/:id/submissions')
  @TenantResource('export_version')
  @RequirePermission('shipments.read')
  submissions(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.read.execute(auth, id);
  }

  /**
   * EXCEL §7 manual fallback: imports a carrier portal's result file (our order reference → waybill). Only
   * approved, not yet submitted items are matched (EXP-12); other rows are listed for review. 409
   * FILE_ALREADY_IMPORTED / VERSION_NOT_IMPORTABLE / NOT_APPROVED / ORDER_ALREADY_SUBMITTED (a concurrent submission of
   * the same order won the per-order index; nothing recorded); 400 MISSING_COLUMNS / EMPTY_FILE.
   * While the R-13 switch is on (11.B.7): only a FILE_B version is accepted (409 VERSION_CHANNEL_NOT_FILE_B /
   * VERSION_CHANNEL_API), and each line completes the MANUAL_SUBMITTING placeholder of its item, also when the version
   * is no longer current (OD-7); 409 CARRIER_CODE_MISMATCH when the file is of another carrier than the start's.
   */
  @Post('export-versions/:id/carrier-results/import')
  @HttpCode(201)
  @Idempotent()
  @ApiZodBody(importBody)
  @TenantResource('export_version', { exampleBody: { carrierCode: 'VTP', filename: 'ket-qua.csv', csv: 'Ma don hang,Ma van don\nABCDEF1234,VTP123456' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-import' } })
  @RequirePermission('shipments.dispatch')
  importFile(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.importResults.execute(auth, id, parseInput(importBody, body));
  }

  @Get('export-versions/:id/carrier-results/imports')
  @TenantResource('export_version')
  @RequirePermission('shipments.read')
  async imports(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.listImports.execute(auth, id) };
  }
}
