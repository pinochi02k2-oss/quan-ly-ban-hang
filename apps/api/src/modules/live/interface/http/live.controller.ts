import { Body, Controller, Get, HttpCode, Param, ParseUUIDPipe, Post, Query } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { z } from 'zod';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantCreate, TenantResource } from '../../../../shared/interface/decorators';
import { Idempotent } from '../../../../shared/interface/idempotency.interceptor';
import { cursorParam, encodeCursor } from '../../../../shared/interface/keyset-cursor';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import {
  AddLiveCode,
  ChangeLivestreamStatus,
  CreateLivestream,
  GetLivestream,
  ImportComments,
  ListComments,
  ListLivestreamChannels,
  ListLivestreams,
  parseCommentsCsv,
  ResolveReviewItem,
} from '../../application/use-cases';
import { ConsolidateLivestream, ListConsolidationRuns } from '../../application/consolidation';
import { ListGoodsForOrder } from '../../application/goods-for-order';
import { ListReviewQueue, ReadReviewItem } from '../../application/review-queue';

const createBody = z.object({
  socialAccountId: z.uuid(),
  title: z.string().trim().min(1).max(200),
  platformLiveId: z.string().regex(/^[A-Za-z0-9._:-]{1,128}$/).nullable().default(null),
  scheduledAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s)).nullable().default(null),
});
const codeBody = z.object({
  /** Normalized to upper case, e.g. "a12" → "A12". */
  liveCode: z.string().trim().transform((s) => s.toUpperCase()).pipe(z.string().regex(/^[A-Z]{1,3}[0-9]{1,4}$/, 'live code like A12')),
  productId: z.uuid(),
});
const commentInput = z.object({
  platformCommentId: z.string().trim().min(1).max(200).nullable().default(null),
  authorPlatformId: z.string().trim().min(1).max(200).nullable().default(null),
  authorName: z.string().trim().min(1).max(200),
  text: z.string().trim().min(1).max(2000),
  platformCreatedAt: z.iso.datetime({ offset: true }).transform((s) => new Date(s)).nullable().default(null),
});
const importBody = z.union([
  z.object({ comments: z.array(commentInput).min(1).max(500) }),
  /** CSV with a header row: comment_id, author_id, author_name, text, created_at (ISO-8601). */
  z.object({ csv: z.string().min(1).max(500_000) }),
]);
const listQuery = z.object({ status: z.enum(['SCHEDULED', 'LIVE', 'ENDED']).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
const commentsQuery = z
  .object({
    status: z.enum(['PENDING', 'NO_INTENT', 'NEEDS_REVIEW', 'ORDERED', 'DISMISSED']).optional(),
    limit: z.coerce.number().int().min(1).max(500).default(200),
    /** Without it the oldest come first, and there are no pages. */
    order: z.literal('newest').optional(),
    /** `nextCursor` of the page before. */
    cursor: z.uuid().optional(),
  })
  .refine((q) => q.cursor === undefined || q.order === 'newest', { message: 'only with order=newest', path: ['cursor'] });
const reviewQuery = z.object({ status: z.enum(['OPEN', 'RESOLVED', 'DISMISSED']).default('OPEN'), cursor: cursorParam.optional(), limit: z.coerce.number().int().min(1).max(200).default(100) });
const goodsQuery = z.object({ q: z.string().trim().min(1).max(100).optional() });
/** The `editSeq` of the comment that the person has read: 409 COMMENT_CHANGED when it says something else by now. */
const editSeq = z.number().int().min(0).optional();
const resolveBody = z.discriminatedUnion('action', [
  z
    .object({
      action: z.literal('CREATE_ITEM'),
      variantId: z.uuid(),
      quantity: z.number().int().min(1).max(10_000),
      /** One more order for these goods, when none of the buyer's orders of the livestream takes them; the note says why. */
      newOrder: z.boolean().default(false),
      note: z.string().trim().min(1).max(500).nullable().default(null),
      editSeq,
    })
    .refine((d) => d.newOrder === (d.note !== null), { message: 'a reason, for a new order and only then', path: ['note'] }),
  z.object({ action: z.literal('DISMISS'), note: z.string().max(500).nullable().default(null), editSeq }),
]);

@ApiTags('live')
@ApiProblems(400, 401, 403, 404, 409)
@Controller()
export class LiveController {
  constructor(
    private readonly createLivestream: CreateLivestream,
    private readonly listLivestreams: ListLivestreams,
    private readonly listChannels: ListLivestreamChannels,
    private readonly getLivestream: GetLivestream,
    private readonly changeStatus: ChangeLivestreamStatus,
    private readonly addCode: AddLiveCode,
    private readonly importComments: ImportComments,
    private readonly listComments: ListComments,
    private readonly listReview: ListReviewQueue,
    private readonly readReview: ReadReviewItem,
    private readonly resolveReview: ResolveReviewItem,
    private readonly consolidate: ConsolidateLivestream,
    private readonly listRuns: ListConsolidationRuns,
    private readonly listGoods: ListGoodsForOrder,
  ) {}

  /** Where a livestream can be made: the active accounts of the shop, by name, and nothing else about them. */
  @Get('livestream-channels')
  @TenantCollection()
  @RequirePermission('live.manage')
  async channels(@Auth() auth: AuthContext) {
    return { items: await this.listChannels.execute(auth) };
  }

  @Get('livestreams')
  @TenantCollection()
  @RequirePermission('live.manage')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    return { items: await this.listLivestreams.execute(auth, parseInput(listQuery, query)) };
  }

  @Post('livestreams')
  @ApiZodBody(createBody)
  @TenantCreate()
  @RequirePermission('live.manage')
  create(@Auth() auth: AuthContext, @Body() body: unknown) {
    return this.createLivestream.execute(auth, parseInput(createBody, body));
  }

  @Get('livestreams/:id')
  @TenantResource('livestream')
  @RequirePermission('live.manage')
  get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.getLivestream.execute(auth, id);
  }

  @Post('livestreams/:id/start')
  @HttpCode(200)
  @TenantResource('livestream')
  @RequirePermission('live.manage')
  start(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.changeStatus.execute(auth, id, 'LIVE');
  }

  /** Ends the livestream and emits `livestream.ended` (consolidation, Phase 7). */
  @Post('livestreams/:id/end')
  @HttpCode(200)
  @TenantResource('livestream')
  @RequirePermission('live.manage')
  end(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.changeStatus.execute(auth, id, 'ENDED');
  }

  @Post('livestreams/:id/items')
  @ApiZodBody(codeBody)
  @TenantResource('livestream', { exampleBody: { liveCode: 'Z9', productId: '00000000-0000-4000-8000-000000000000' } })
  @RequirePermission('live.manage')
  addLiveCode(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.addCode.execute(auth, id, parseInput(codeBody, body));
  }

  /** Manual entry or CSV paste. Duplicates are ignored, edits recorded; then processed in platform-time order. */
  @Post('livestreams/:id/comments/import')
  @HttpCode(200)
  @Idempotent()
  @ApiZodBody(importBody)
  @TenantResource('livestream', { exampleBody: { comments: [{ authorName: 'x', text: 'x' }] }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-import' } })
  @RequirePermission('live.manage')
  import(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    const b = parseInput(importBody, body);
    return this.importComments.execute(auth, id, 'csv' in b ? parseCommentsCsv(b.csv) : b.comments.map((c) => ({ ...c })));
  }

  /** The oldest first, or with `order=newest` the newest first and in pages. */
  @Get('livestreams/:id/comments')
  @TenantResource('livestream')
  @RequirePermission('live.manage')
  async comments(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() query: unknown) {
    const { order, cursor, ...p } = parseInput(commentsQuery, query);
    if (order === undefined) return { items: await this.listComments.execute(auth, id, p) };
    const { items, next } = await this.listComments.newest(auth, id, { ...p, after: cursor ?? null });
    return { items, nextCursor: next };
  }

  /** Starts a MANUAL consolidation run of an ENDED livestream (the automatic one runs on `livestream.ended`). */
  @Post('livestreams/:id/consolidate')
  @HttpCode(200)
  @TenantResource('livestream')
  @RequirePermission('live.manage')
  runConsolidation(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.consolidate.execute({ tenantId: auth.tenantId, userId: auth.userId }, id, 'MANUAL');
  }

  @Get('livestreams/:id/consolidation-runs')
  @TenantResource('livestream')
  @RequirePermission('live.manage')
  async runs(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return { items: await this.listRuns.execute(auth, id) };
  }

  /**
   * The goods that can be added to an order, 50 at most (`more`: there are others): those that its livestream shows, or with `q` those of
   * the shop that have all these words in live code, name, SKU or attributes, accents ignored.
   */
  @Get('orders/:id/goods')
  @TenantResource('order')
  @RequirePermission('orders.manage')
  goods(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Query() query: unknown) {
    return this.listGoods.execute(auth, id, parseInput(goodsQuery, query).q ?? null);
  }

  /** Comments that wait for a person, the oldest first; or closed ones, the last decision first. */
  @Get('review-queue')
  @TenantCollection()
  @RequirePermission('orders.manage')
  async review(@Auth() auth: AuthContext, @Query() query: unknown) {
    const { status, cursor, limit } = parseInput(reviewQuery, query);
    const page = await this.listReview.execute(auth, { status, after: cursor ?? null, limit });
    return { items: page.items, nextCursor: encodeCursor(page.next) };
  }

  /** One comment with what a person needs to decide about it: the orders of the buyer, the goods, and what `resolve` would do now. */
  @Get('review-queue/:id')
  @TenantResource('review_item')
  @RequirePermission('orders.manage')
  reviewItem(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string) {
    return this.readReview.execute(auth, id);
  }

  /**
   * CREATE_ITEM takes a candidate of the parser, or a variant of the lineup when there are none (409 REVIEW_VARIANT_NOT_ALLOWED). The goods go
   * into the buyer's newest order of the livestream that takes them. When none does, because a carrier has it or may have it (409
   * REVIEW_AFTER_SUBMISSION) or all are cancelled (409 ORDER_NOT_DRAFT), `newOrder` with a note opens one more; it needs an approval of its own
   * like every order. 409 ORDER_TAKES_GOODS: one of them does take them, or the buyer has none yet. 409 INSUFFICIENT_STOCK: a new order never
   * waits for stock. An edited comment (its line exists) takes `newOrder` only: 409 REVIEW_NOT_ORDERABLE without it.
   */
  @Post('review-queue/:id/resolve')
  @HttpCode(200)
  @Idempotent()
  @ApiZodBody(resolveBody)
  @TenantResource('review_item', { exampleBody: { action: 'DISMISS' }, exampleHeaders: { 'Idempotency-Key': 'xt-probe-review' } })
  @RequirePermission('orders.manage')
  resolve(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown) {
    return this.resolveReview.execute(auth, id, parseInput(resolveBody, body));
  }
}
