import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantCreate, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { requireIfMatch, setEtag } from '../../../../shared/interface/versioning';
import {
  AddCustomerAddress,
  CreateCustomer,
  GetCustomer,
  LinkCustomerIdentity,
  ListCustomers,
  UpdateCustomer,
  UpdateCustomerAddress,
  RecordConsent,
  GetConsents,
} from '../../application/use-cases';

/** Any spelling of a Vietnamese mobile number; the use case normalizes and validates it. */
const phone = z.string().trim().min(9).max(20);
const status = z.enum(['active', 'archived']);
const identityBody = z.object({
  platform: z.enum(['FACEBOOK_PAGE', 'TIKTOK', 'MANUAL']),
  platformUserId: z.string().trim().min(1).max(200),
  displayName: z.string().trim().max(200).nullable().default(null),
});
const customerBody = z.object({
  displayName: z.string().trim().min(1).max(200),
  phone: phone.nullable().default(null),
  note: z.string().max(2000).nullable().default(null),
  identities: z.array(identityBody).max(10).default([]),
});
const customerPatch = z
  .object({ displayName: z.string().trim().min(1).max(200), phone: phone.nullable(), note: z.string().max(2000).nullable(), status })
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'nothing to update');
/** 2025 administrative model: 2-digit province code, 5-digit ward code; district only for legacy data. */
const addressFields = {
  recipientName: z.string().trim().min(1).max(200),
  phone,
  provinceCode: z.string().regex(/^\d{2}$/, 'province code, 2 digits'),
  districtCode: z.string().regex(/^\d{3}$/, 'district code, 3 digits').nullable(),
  wardCode: z.string().regex(/^\d{5}$/, 'ward code, 5 digits'),
  line: z.string().trim().min(1).max(500),
  isDefault: z.boolean(),
};
const addressBody = z.object({ ...addressFields, districtCode: addressFields.districtCode.default(null), isDefault: addressFields.isDefault.default(false) });
const addressPatch = z
  .object({ ...addressFields, status })
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'nothing to update');
const listQuery = z.object({
  phone: phone.optional(),
  q: z.string().trim().min(1).max(100).optional(),
  status: status.optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const consentBody = z.object({
  purpose: z.enum(['ORDER_UPDATES', 'MARKETING']),
  channel: z.enum(['MESSENGER', 'ZALO', 'SMS', 'PHONE', 'EMAIL']),
  action: z.enum(['GRANTED', 'WITHDRAWN']),
  noticeVersion: z.string().trim().min(1).max(50),
  evidenceRef: z.string().trim().min(1).max(500).nullable().default(null),
});

const exampleAddress = { recipientName: 'X', phone: '0912345678', provinceCode: '01', wardCode: '00001', line: 'x' };

/** Every change of an erased customer answers 409 CUSTOMER_ERASED. */
@ApiTags('customers')
@ApiProblems(400, 401, 403, 404, 409, 412, 428)
@Controller()
export class CustomersController {
  constructor(
    private readonly createCustomer: CreateCustomer,
    private readonly listCustomers: ListCustomers,
    private readonly getCustomer: GetCustomer,
    private readonly updateCustomer: UpdateCustomer,
    private readonly linkIdentity: LinkCustomerIdentity,
    private readonly addAddress: AddCustomerAddress,
    private readonly updateAddress: UpdateCustomerAddress,
    private readonly recordConsent: RecordConsent,
    private readonly getConsents: GetConsents,
  ) {}

  @Get('customers/:id/consents')
  @TenantResource('customer')
  @RequirePermission('customers.manage')
  consents(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.getConsents.execute(auth, id);
  }

  /** Append-only consent decision (PDPL). The latest record per purpose and channel is the current state. */
  @Post('customers/:id/consents')
  @ApiZodBody(consentBody)
  @TenantResource('customer', { exampleBody: { purpose: 'ORDER_UPDATES', channel: 'SMS', action: 'GRANTED', noticeVersion: 'v1' } })
  @RequirePermission('customers.manage')
  addConsent(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.recordConsent.execute(auth, id, parseInput(consentBody, body));
  }

  /** Phones are masked in lists. Search by `phone` (exact, any spelling) or `q` (name contains). */
  @Get('customers')
  @TenantCollection()
  @RequirePermission('customers.manage')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    return { items: await this.listCustomers.execute(auth, parseInput(listQuery, query)) };
  }

  @Post('customers')
  @ApiZodBody(customerBody)
  @TenantCreate()
  @RequirePermission('customers.manage')
  async create(@Auth() auth: AuthContext, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const c = await this.createCustomer.execute(auth, parseInput(customerBody, body));
    setEtag(res, c.version);
    return c;
  }

  /** Full detail with clear phone and addresses; every call is audited. */
  @Get('customers/:id')
  @TenantResource('customer')
  @RequirePermission('customers.manage')
  async get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const c = await this.getCustomer.execute(auth, id);
    setEtag(res, c.version);
    return c;
  }

  @Patch('customers/:id')
  @ApiZodBody(customerPatch)
  @TenantResource('customer', { exampleBody: { note: 'x' }, exampleHeaders: { 'If-Match': '"1"' } })
  @RequirePermission('customers.manage')
  async patch(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const patch = parseInput(customerPatch, body);
    const c = await this.updateCustomer.execute(auth, id, requireIfMatch(ifMatch), patch);
    setEtag(res, c.version);
    return c;
  }

  @Post('customers/:id/identities')
  @ApiZodBody(identityBody)
  @TenantResource('customer', { exampleBody: { platform: 'MANUAL', platformUserId: 'xt-probe' } })
  @RequirePermission('customers.manage')
  link(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.linkIdentity.execute(auth, id, parseInput(identityBody, body));
  }

  @Post('customers/:id/addresses')
  @ApiZodBody(addressBody)
  @TenantResource('customer', { exampleBody: exampleAddress })
  @RequirePermission('customers.manage')
  async createAddress(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const a = await this.addAddress.execute(auth, id, parseInput(addressBody, body));
    setEtag(res, a.version);
    return a;
  }

  @Patch('addresses/:id')
  @ApiZodBody(addressPatch)
  @TenantResource('address', { exampleBody: { recipientName: 'x' }, exampleHeaders: { 'If-Match': '"1"' } })
  @RequirePermission('customers.manage')
  async patchAddress(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const patch = parseInput(addressPatch, body);
    const a = await this.updateAddress.execute(auth, id, requireIfMatch(ifMatch), patch);
    setEtag(res, a.version);
    return a;
  }
}
