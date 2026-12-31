import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Money } from '../../../../shared/domain/money';
import { Auth, RequirePermission, TenantCollection, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { cursorParam, encodeCursor } from '../../../../shared/interface/keyset-cursor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { ReadOrderOptions } from '../../application/options';
import { DecideOrderChange, RecordChangeOutcome, RequestOrderChange, WithdrawOrderChange } from '../../application/use-cases';
import { ReadChangeRequests } from '../../application/views';
import { FAILURE_REASONS, PARTS, needsCod } from '../../domain/change';

/** Money on the wire: a decimal string of whole đồng (ADR-003). */
const vnd = z.string().regex(/^\d{1,15}$/, 'amount must be a whole-đồng decimal string, e.g. "150000"');
const reason = z.string().trim().min(3).max(500);
const line = z
  .object({ itemId: z.uuid(), quantity: z.number().int().min(1).max(10_000).optional(), remove: z.literal(true).optional(), lineDiscount: vnd.optional() })
  .strict()
  .refine((l) => [l.quantity, l.remove, l.lineDiscount].some((v) => v !== undefined), 'nothing to change')
  .refine((l) => l.remove === undefined || (l.quantity === undefined && l.lineDiscount === undefined), 'a line that is taken out has no other change');
const askBody = z
  .object({
    /** The `version` of the order that the person saw. */
    orderVersion: z.number().int().min(1),
    reason,
    /** Another address of the same buyer. */
    address: z.object({ addressId: z.uuid() }).strict().optional(),
    /** Null takes the notes away. */
    notes: z.string().max(2000).nullable().optional(),
    shippingFee: vnd.optional(),
    orderDiscount: vnd.optional(),
    lines: z
      .array(line)
      .max(100)
      .refine((ls) => new Set(ls.map((l) => l.itemId)).size === ls.length, 'a line is named twice')
      .default([]),
    /** Parts that go back to what the parcel holds, because the carrier did not carry out their last change. */
    undo: z.array(z.enum(PARTS)).max(PARTS.length).default([]),
    /** For less of a product in a parcel that LSC does not track: the portal of the carrier shows no pickup. */
    noPickupOnPortal: z.literal(true).optional(),
  })
  .strict();
const decideBody = z.object({ decision: z.enum(['APPROVE', 'REJECT']), note: z.string().trim().min(1).max(500).nullable().default(null) }).strict();
const withdrawBody = z.object({ reason }).strict();
const outcomeBody = z
  .object({
    part: z.enum(PARTS),
    outcome: z.enum(['SUCCEEDED', 'FAILED', 'UNKNOWN']),
    /** With FAILED, and only then. */
    reason: z.enum(FAILURE_REASONS).nullable().default(null),
    /** The COD that the portal shows afterwards, for goods or money that the carrier changed. */
    codOnPortal: vnd.nullable().default(null),
    note: z.string().trim().min(1).max(500).nullable().default(null),
  })
  .strict()
  .refine((o) => (o.reason !== null) === (o.outcome === 'FAILED'), { message: 'a failure has a reason, and nothing else has', path: ['reason'] })
  .refine((o) => o.codOnPortal === null || (o.outcome === 'SUCCEEDED' && needsCod(o.part)), { message: 'only for goods or money that the carrier changed', path: ['codOnPortal'] });
const listQuery = z.object({ list: z.enum(['to_decide', 'on_portal', 'to_finish']), cursor: cursorParam.optional(), limit: z.coerce.number().int().min(1).max(100).default(50) }).strict();

/**
 * Requests to change an order that a carrier has (ADR-016 §3.3 point 6 and §3.10). No carrier is called: a person changes the parcel on
 * the portal of the carrier and writes down here what came of it. Every write and every list answers without personal data. The lists, one
 * request, the decision and the withdrawal are for cancellations as well (`OrderCancellationsController`).
 */
@ApiTags('order-changes')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class OrderChangesController {
  constructor(
    private readonly requestChange: RequestOrderChange,
    private readonly decideChange: DecideOrderChange,
    private readonly withdrawChange: WithdrawOrderChange,
    private readonly recordOutcome: RecordChangeOutcome,
    private readonly reads: ReadChangeRequests,
    private readonly readOptions: ReadOrderOptions,
  ) {}

  /**
   * What staff can do with the order now and why not, for the screens: whether it is locked, the parcel, the open request, which parts a
   * change may have, and whether it can be cancelled directly or by a request. The refusals are those of the routes that do it. `versions`:
   * how an order that is not locked gets into an export version after a change, and how many approved orders would need a new approval.
   */
  @Get('orders/:id/change-options')
  @TenantResource('order')
  @RequirePermission('orders.read')
  options(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.readOptions.execute(auth, id);
  }

  /**
   * Asks for a change of an order that a carrier has; nothing changes yet. 409 ORDER_NOT_LOCKED (change the order itself), ORDER_CANCELLED,
   * ORDER_HOLD_OPEN, CARRIER_OUTCOME_UNKNOWN, CHANGE_REQUEST_OPEN, CHANGE_NOT_POSSIBLE (the parcel is too far), CHANGE_OUTCOME_MISSING,
   * PICKUP_STATEMENT_NEEDED, CHANGE_CANNOT_ADD_GOODS, CHANGE_REMOVES_LAST_PRODUCT, CHANGE_WITHOUT_EFFECT, UNDO_NOT_NEEDED,
   * INSUFFICIENT_STOCK; 412 VERSION_CONFLICT when the order is not the one that `orderVersion` names.
   */
  @Post('orders/:id/change-requests')
  @Idempotent()
  @ApiZodBody(askBody)
  @ApiProblems(400, 401, 403, 404, 409, 412)
  @TenantResource('order', { exampleBody: { orderVersion: 1, reason: 'khách nhắn xin đổi', notes: 'Giao buổi tối' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-change' } })
  @RequirePermission('orders.manage')
  ask(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { address, notes, shippingFee, orderDiscount, lines, ...b } = parseInput(askBody, body);
    return this.requestChange.execute(auth, id, {
      ...b,
      noPickupOnPortal: b.noPickupOnPortal ?? false,
      ...(address ? { addressId: address.addressId } : {}),
      ...(notes === undefined ? {} : { notes }),
      ...(shippingFee === undefined ? {} : { shippingFee: Money.parse(shippingFee) }),
      ...(orderDiscount === undefined ? {} : { orderDiscount: Money.parse(orderDiscount) }),
      lines: lines.map(({ lineDiscount, ...l }) => ({ ...l, ...(lineDiscount === undefined ? {} : { lineDiscount: Money.parse(lineDiscount) }) })),
    });
  }

  /** The requests about an order, the latest first. */
  @Get('orders/:id/change-requests')
  @TenantResource('order')
  @RequirePermission('orders.read')
  async ofOrder(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.reads.ofOrder(auth, id) };
  }

  /**
   * `list=to_decide`: waiting for a decision. `list=on_portal`: approved, with something left to do on the portal of the carrier.
   * `list=to_finish`: approved cancellations with nothing left there; `waitsFor` says what is missing. The oldest first.
   */
  @Get('order-change-requests')
  @ApiProblems(400, 401, 403)
  @TenantCollection()
  @RequirePermission('orders.read')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const q = parseInput(listQuery, query);
    const page = await this.reads.page(auth, { list: q.list, after: q.cursor ?? null, limit: q.limit });
    return { items: page.items, nextCursor: encodeCursor(page.next) };
  }

  /** One request with everything it says, the address and the notes too. */
  @Get('order-change-requests/:id')
  @TenantResource('order_change_request')
  @RequirePermission('orders.read')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.reads.get(auth, id);
  }

  /**
   * Approves a request or turns it down (a note says why). An approved change is in the order at once; an approved cancellation ends the
   * order once nothing is at the carrier and no money is held. Only with the role `order_change_approver`, as an owner or a manager, and
   * never about one's own request: 403 APPROVER_ROLE_MISSING, APPROVER_NOT_ELIGIBLE, OPERATOR_NOT_ALLOWED, SEPARATION_OF_DUTIES. An
   * approval meets the same refusals as asking, by the state of now, and CHANGE_REQUEST_OUTDATED; the request then stays open.
   */
  @Post('order-change-requests/:id/decision')
  @HttpCode(200)
  @Idempotent()
  @ApiZodBody(decideBody)
  @ApiProblems(400, 401, 403, 404, 409, 412)
  @TenantResource('order_change_request', { exampleBody: { decision: 'APPROVE' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-decide' } })
  @RequirePermission('orders.read')
  decide(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.decideChange.execute(auth, id, parseInput(decideBody, body));
  }

  /** Takes back a request that nobody has decided about. */
  @Post('order-change-requests/:id/withdraw')
  @HttpCode(200)
  @ApiZodBody(withdrawBody)
  @TenantResource('order_change_request', { exampleBody: { reason: 'khách thôi không đổi nữa' } })
  @RequirePermission('orders.manage')
  withdraw(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.withdrawChange.execute(auth, id, parseInput(withdrawBody, body).reason);
  }

  /**
   * What the carrier did with one part of an applied change. 409 NOT_A_CHANGE, CHANGE_NOT_APPLIED, PART_NOT_CHANGED, NOTHING_ON_PORTAL, CHANGED_AGAIN (a
   * later request has the part), COD_ON_PORTAL_DIFFERS (the portal has to show the COD of the change, or the one of now).
   */
  @Post('order-change-requests/:id/outcomes')
  @HttpCode(200)
  @ApiZodBody(outcomeBody)
  @TenantResource('order_change_request', { exampleBody: { part: 'NOTES', outcome: 'SUCCEEDED' } })
  @RequirePermission('orders.manage')
  record(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const { codOnPortal, ...o } = parseInput(outcomeBody, body);
    return this.recordOutcome.execute(auth, id, { ...o, codOnPortal: codOnPortal === null ? null : Money.parse(codOnPortal) });
  }
}
