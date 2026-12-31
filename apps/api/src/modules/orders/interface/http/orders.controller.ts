import { Body, Controller, Get, Headers, HttpCode, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { Money } from '../../../../shared/domain/money';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantCreate, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { requireIfMatch, setEtag } from '../../../../shared/interface/versioning';
import { AddOrderItem, CancelOrder, ConfirmOrder, CreateOrder, GetOrder, ListOrders, RemoveOrderItem, UpdateOrder, UpdateOrderItem } from '../../application/use-cases';

/** Money on the wire: a decimal string of whole đồng (ADR-003). */
const vnd = z.string().regex(/^\d{1,15}$/, 'amount must be a whole-đồng decimal string, e.g. "150000"');
const itemBody = z.object({
  variantId: z.uuid(),
  quantity: z.number().int().min(1).max(10_000),
  lineDiscount: vnd.default('0'),
  sourceCommentId: z.string().trim().min(1).max(200).nullable().default(null),
});
const orderBody = z
  .object({
    customerId: z.uuid(),
    /** Omit to use the customer's default address; null for none yet. */
    addressId: z.uuid().nullable().optional(),
    source: z.enum(['MANUAL', 'COMMENT', 'REVIEW']).default('MANUAL'),
    /** Makes creation idempotent: the same (source, sourceRef) always returns the same order. LSC finds its own orders by `live:` and `review:`. */
    sourceRef: z
      .string()
      .trim()
      .min(1)
      .max(200)
      .regex(/^(?!(live|review):)/i, 'a reference that begins with live: or review: is of LSC itself')
      .nullable()
      .default(null),
    items: z.array(itemBody).max(50).default([]),
    shippingFee: vnd.default('0'),
    orderDiscount: vnd.default('0'),
    notes: z.string().max(2000).nullable().default(null),
  })
  .refine((o) => o.source === 'MANUAL' || o.sourceRef !== null, { message: 'sourceRef is required for COMMENT and REVIEW orders', path: ['sourceRef'] });
const orderPatch = z
  .object({ addressId: z.uuid(), shippingFee: vnd, orderDiscount: vnd, notes: z.string().max(2000).nullable() })
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'nothing to update');
const itemPatch = z
  .object({ quantity: z.number().int().min(1).max(10_000), lineDiscount: vnd })
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'nothing to update');
const cancelBody = z.object({ reason: z.string().trim().min(1).max(500) });
const listQuery = z.object({
  status: z.enum(['DRAFT', 'CONFIRMED', 'CANCELLED']).optional(),
  customerId: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(50),
});

const toItem = (i: z.infer<typeof itemBody>) => ({ ...i, lineDiscount: Money.parse(i.lineDiscount) });
const ifMatch = { 'If-Match': '"1"' };

@ApiTags('orders')
@ApiProblems(400, 401, 403, 404, 409, 412, 428)
@Controller()
export class OrdersController {
  constructor(
    private readonly createOrder: CreateOrder,
    private readonly listOrders: ListOrders,
    private readonly getOrder: GetOrder,
    private readonly updateOrder: UpdateOrder,
    private readonly addItem: AddOrderItem,
    private readonly updateItem: UpdateOrderItem,
    private readonly removeItem: RemoveOrderItem,
    private readonly confirmOrder: ConfirmOrder,
    private readonly cancelOrder: CancelOrder,
  ) {}

  /** No personal data in lists. */
  @Get('orders')
  @TenantCollection()
  @RequirePermission('orders.read')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    return { items: await this.listOrders.execute(auth, parseInput(listQuery, query)) };
  }

  /** 201 when created; 200 with the existing order when (source, sourceRef) was already used. */
  @Post('orders')
  @Idempotent()
  @ApiZodBody(orderBody)
  @TenantCreate()
  @RequirePermission('orders.manage')
  async create(@Auth() auth: AuthContext, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const b = parseInput(orderBody, body);
    const { order, created } = await this.createOrder.execute(auth, {
      ...b,
      addressId: b.addressId,
      items: b.items.map(toItem),
      shippingFee: Money.parse(b.shippingFee),
      orderDiscount: Money.parse(b.orderDiscount),
    });
    if (!created) res.status(200);
    setEtag(res, order.version);
    return order;
  }

  /** With the later orders of the same buyer that were opened beside it, or the one that it follows (ADR-016 T-11). */
  @Get('orders/:id')
  @TenantResource('order')
  @RequirePermission('orders.read')
  async get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const o = await this.getOrder.execute(auth, id);
    setEtag(res, o.version);
    return o;
  }

  @Patch('orders/:id')
  @ApiZodBody(orderPatch)
  @TenantResource('order', { exampleBody: { notes: 'x' }, exampleHeaders: ifMatch })
  @RequirePermission('orders.manage')
  async patch(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatchHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const b = parseInput(orderPatch, body);
    const o = await this.updateOrder.execute(auth, id, requireIfMatch(ifMatchHeader), {
      ...b,
      shippingFee: b.shippingFee === undefined ? undefined : Money.parse(b.shippingFee),
      orderDiscount: b.orderDiscount === undefined ? undefined : Money.parse(b.orderDiscount),
    });
    setEtag(res, o.version);
    return o;
  }

  /** If-Match carries the order version. The unit price is always the variant's current price. */
  @Post('orders/:id/items')
  @ApiZodBody(itemBody)
  @TenantResource('order', { exampleBody: { variantId: '00000000-0000-4000-8000-000000000000', quantity: 1 }, exampleHeaders: ifMatch })
  @RequirePermission('orders.manage')
  async addOrderItem(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatchHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const item = toItem(parseInput(itemBody, body));
    const o = await this.addItem.execute(auth, id, requireIfMatch(ifMatchHeader), item);
    setEtag(res, o.version);
    return o;
  }

  /** If-Match carries the version of the order the item belongs to. */
  @Patch('order-items/:id')
  @ApiZodBody(itemPatch)
  @TenantResource('order_item', { exampleBody: { quantity: 1 }, exampleHeaders: ifMatch })
  @RequirePermission('orders.manage')
  async patchItem(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatchHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const b = parseInput(itemPatch, body);
    const o = await this.updateItem.execute(auth, id, requireIfMatch(ifMatchHeader), {
      quantity: b.quantity,
      lineDiscount: b.lineDiscount === undefined ? undefined : Money.parse(b.lineDiscount),
    });
    setEtag(res, o.version);
    return o;
  }

  @Post('order-items/:id/remove')
  @HttpCode(200)
  @TenantResource('order_item', { exampleHeaders: ifMatch })
  @RequirePermission('orders.manage')
  async remove(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('if-match') ifMatchHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const o = await this.removeItem.execute(auth, id, requireIfMatch(ifMatchHeader));
    setEtag(res, o.version);
    return o;
  }

  /**
   * By hand; the approval of an export version confirms its orders by itself. The use case checks who may, after the order is found (another
   * shop's id is 404), and audits each refusal: 403 CONFIRMER_ROLE_MISSING / CONFIRMER_NOT_ELIGIBLE / OPERATOR_NOT_ALLOWED.
   */
  @Post('orders/:id/confirm')
  @HttpCode(200)
  @TenantResource('order', { exampleHeaders: ifMatch })
  async confirm(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Headers('if-match') ifMatchHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const o = await this.confirmOrder.execute(auth, id, requireIfMatch(ifMatchHeader));
    setEtag(res, o.version);
    return o;
  }

  @Post('orders/:id/cancel')
  @HttpCode(200)
  @ApiZodBody(cancelBody)
  @TenantResource('order', { exampleBody: { reason: 'x' }, exampleHeaders: ifMatch })
  @RequirePermission('orders.manage')
  async cancel(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatchHeader: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const o = await this.cancelOrder.execute(auth, id, requireIfMatch(ifMatchHeader), parseInput(cancelBody, body).reason);
    setEtag(res, o.version);
    return o;
  }
}
