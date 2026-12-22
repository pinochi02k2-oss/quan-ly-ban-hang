import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import { Money } from '../../../../shared/domain/money';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantCreate, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import {
  ConfirmReconciliationItem,
  CreatePayeeAccount,
  GetOrderVietQr,
  GetReconciliationRun,
  ImportBankStatement,
  ListPayeeAccounts,
  ListReconciliationItems,
  RejectReconciliationItem,
} from '../../application/reconciliation';

const statementBody = z.object({
  format: z.literal('GENERIC_CSV'),
  filename: z.string().trim().min(1).max(200),
  /** The CSV text (date,amount,description[,reference]); at most 2 MB. */
  content: z.string().min(1).max(2_000_000),
});
const itemsQuery = z.object({ status: z.enum(['UNMATCHED', 'PROPOSED', 'CONFIRMED', 'REJECTED', 'MISMATCH']).optional(), limit: z.coerce.number().int().min(1).max(500).default(200) });
const rejectBody = z.object({ reason: z.string().trim().min(1).max(500) });
const payeeBody = z.object({
  bankBin: z.string().regex(/^\d{6}$/, 'NAPAS bank BIN, 6 digits'),
  accountNumber: z.string().regex(/^\d{6,19}$/),
  /** As printed by the bank: upper-case ASCII without accents, e.g. "NGUYEN VAN A". */
  accountName: z.string().trim().toUpperCase().pipe(z.string().regex(/^[A-Z0-9 ]{1,50}$/, 'upper-case ASCII without accents')),
  isDefault: z.boolean().default(false),
});
const qrQuery = z.object({ amount: z.string().regex(/^[1-9]\d{0,14}$/).optional() });

@ApiTags('reconciliation')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class ReconciliationController {
  constructor(
    private readonly importStatement: ImportBankStatement,
    private readonly getRun: GetReconciliationRun,
    private readonly listItems: ListReconciliationItems,
    private readonly confirmItem: ConfirmReconciliationItem,
    private readonly rejectItem: RejectReconciliationItem,
    private readonly createPayee: CreatePayeeAccount,
    private readonly listPayees: ListPayeeAccounts,
    private readonly vietQr: GetOrderVietQr,
  ) {}

  /** Imports a statement; matches are proposals until confirmed. 409 STATEMENT_ALREADY_IMPORTED for the same file. */
  @Post('reconciliation/statements')
  @Idempotent()
  @ApiZodBody(statementBody)
  @TenantCreate()
  @RequirePermission('reconciliation.manage')
  import(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.importStatement.execute(auth, parseInput(statementBody, body));
  }

  @Get('reconciliation/runs/:id')
  @TenantResource('reconciliation_run')
  @RequirePermission('reconciliation.manage')
  run(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.getRun.execute(auth, id);
  }

  @Get('reconciliation/items')
  @TenantCollection()
  @RequirePermission('reconciliation.manage')
  async items(@Auth() auth: AuthContext, @Query() query: unknown) {
    return { items: await this.listItems.execute(auth, parseInput(itemsQuery, query)) };
  }

  /** VERIFIED + MATCHED for the proposed payment. 403 SEPARATION_OF_DUTIES for whoever recorded it. */
  @Post('reconciliation/items/:id/confirm')
  @HttpCode(200)
  @TenantResource('reconciliation_item')
  @RequirePermission('payments.verify')
  confirm(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.confirmItem.execute(auth, id);
  }

  /**
   * REJECTED; a PENDING import-created payment is rejected too, and that needs payments.verify as well (403 FORBIDDEN).
   * 403 SEPARATION_OF_DUTIES for the user whose import recorded it (ADR-016 D3, OPEN-9).
   */
  @Post('reconciliation/items/:id/reject')
  @HttpCode(200)
  @ApiZodBody(rejectBody)
  @TenantResource('reconciliation_item', { exampleBody: { reason: 'x' } })
  @RequirePermission('reconciliation.manage')
  reject(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.rejectItem.execute(auth, id, parseInput(rejectBody, body).reason);
  }

  @Get('payee-accounts')
  @TenantCollection()
  @RequirePermission('payments.read')
  async payees(@Auth() auth: AuthContext) {
    return { items: await this.listPayees.execute(auth) };
  }

  @Post('payee-accounts')
  @ApiZodBody(payeeBody)
  @TenantCreate()
  @RequirePermission('tenant.settings_manage')
  async addPayee(@Auth() auth: AuthContext, @Body() body: unknown) {
    return { items: await this.createPayee.execute(auth, parseInput(payeeBody, body)) };
  }

  /** EMVCo/VietQR payload with "LSC <orderRef>"; default amount = outstanding merchandise (calculator). */
  @Get('orders/:id/vietqr')
  @TenantResource('order')
  @RequirePermission('payments.read')
  qr(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() query: unknown) {
    const q = parseInput(qrQuery, query);
    return this.vietQr.execute(auth, id, q.amount === undefined ? undefined : Money.parse(q.amount));
  }
}
