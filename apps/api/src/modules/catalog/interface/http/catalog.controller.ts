import { Body, Controller, Get, Headers, Param, ParseUUIDPipe, Patch, Post, Query, Res } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import type { Response } from 'express';
import { z } from 'zod';
import { Money } from '../../../../shared/domain/money';
import type { AuthContext } from '../../../../shared/domain/auth-context';
import { Auth, RequirePermission, TenantCollection, TenantCreate, TenantResource } from '../../../../shared/interface/decorators';
import { ApiProblems, ApiZodBody } from '../../../../shared/interface/openapi';
import { parseInput } from '../../../../shared/interface/validation';
import { requireIfMatch, setEtag } from '../../../../shared/interface/versioning';
import { MOST_PIECES } from '../../application/ports';
import { AddVariant, CreateProduct, GetProduct, ListProducts, UpdateProduct, UpdateVariant } from '../../application/use-cases';

/** Money on the wire: a decimal string of whole đồng (ADR-003). JSON numbers are rejected. */
const vnd = z.string().regex(/^\d{1,15}$/, 'amount must be a whole-đồng decimal string, e.g. "150000"');
const attributes = z.record(z.string().min(1).max(40), z.string().max(100)).refine((a) => Object.keys(a).length <= 10, 'at most 10 attributes');
const variantBody = z.object({
  sku: z.string().regex(/^[A-Za-z0-9._-]{1,64}$/),
  attributes: attributes.default({}),
  price: vnd,
  weightG: z.number().int().min(1).max(100_000).nullable().default(null),
  sellableQty: z.number().int().min(0).max(MOST_PIECES).default(0),
});
const productBody = z.object({
  name: z.string().trim().min(1).max(200),
  description: z.string().max(5000).nullable().default(null),
  variants: z.array(variantBody).max(100).default([]),
});
const productPatch = z
  .object({ name: z.string().trim().min(1).max(200), description: z.string().max(5000).nullable(), status: z.enum(['active', 'archived']) })
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'nothing to update');
const variantPatch = z
  .object({
    price: vnd,
    /** What is left, as a number that somebody has counted. Orders that take pieces meanwhile are lost in it; `stockChange` keeps them. */
    sellableQty: z.number().int().min(0).max(MOST_PIECES),
    /** Pieces more or less than what is left at that moment. */
    stockChange: z.number().int().min(-MOST_PIECES).max(MOST_PIECES).refine((n) => n !== 0, 'a number other than 0'),
    status: z.enum(['active', 'archived']),
    attributes,
    weightG: z.number().int().min(1).max(100_000).nullable(),
  })
  .partial()
  .refine((p) => Object.keys(p).length > 0, 'nothing to update')
  .refine((p) => p.sellableQty === undefined || p.stockChange === undefined, { message: 'not together with sellableQty', path: ['stockChange'] });
const listQuery = z.object({
  status: z.enum(['active', 'archived']).optional(),
  q: z.string().trim().min(1).max(100).optional(),
  /** `nextCursor` of the page before. */
  cursor: z.uuid().optional(),
  limit: z.coerce.number().int().min(1).max(200).default(100),
});

const toNewVariant = (v: z.infer<typeof variantBody>) => ({ ...v, price: Money.parse(v.price) });

@ApiTags('catalog')
@ApiProblems(400, 401, 403, 404, 409, 412, 428)
@Controller()
export class CatalogController {
  constructor(
    private readonly createProduct: CreateProduct,
    private readonly listProducts: ListProducts,
    private readonly getProduct: GetProduct,
    private readonly updateProduct: UpdateProduct,
    private readonly addVariant: AddVariant,
    private readonly updateVariant: UpdateVariant,
  ) {}

  /** By name. `q`: every word has to stand in the name, or in the name, SKU and attributes of one variant; accents are ignored. */
  @Get('products')
  @TenantCollection()
  @RequirePermission('catalog.read')
  async list(@Auth() auth: AuthContext, @Query() query: unknown) {
    const { q, cursor, ...rest } = parseInput(listQuery, query);
    const { items, next } = await this.listProducts.execute(auth, { ...rest, q: q ?? null, after: cursor ?? null });
    return { items, nextCursor: next };
  }

  @Post('products')
  @ApiZodBody(productBody)
  @TenantCreate()
  @RequirePermission('catalog.manage')
  async create(@Auth() auth: AuthContext, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const b = parseInput(productBody, body);
    const p = await this.createProduct.execute(auth, { name: b.name, description: b.description, variants: b.variants.map(toNewVariant) });
    setEtag(res, p.version);
    return p;
  }

  @Get('products/:id')
  @TenantResource('product')
  @RequirePermission('catalog.read')
  async get(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Res({ passthrough: true }) res: Response) {
    const p = await this.getProduct.execute(auth, id);
    setEtag(res, p.version);
    return p;
  }

  @Patch('products/:id')
  @ApiZodBody(productPatch)
  @TenantResource('product', { exampleBody: { name: 'x' }, exampleHeaders: { 'If-Match': '"1"' } })
  @RequirePermission('catalog.manage')
  async patch(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const patch = parseInput(productPatch, body);
    const p = await this.updateProduct.execute(auth, id, requireIfMatch(ifMatch), patch);
    setEtag(res, p.version);
    return p;
  }

  @Post('products/:id/variants')
  @ApiZodBody(variantBody)
  @TenantResource('product', { exampleBody: { sku: 'XT-PROBE', price: '1' } })
  @RequirePermission('catalog.manage')
  async createVariant(@Auth() auth: AuthContext, @Param('id', ParseUUIDPipe) id: string, @Body() body: unknown, @Res({ passthrough: true }) res: Response) {
    const v = await this.addVariant.execute(auth, id, toNewVariant(parseInput(variantBody, body)));
    setEtag(res, v.version);
    return v;
  }

  /** `stockChange` adds to what is left now, or takes away: 409 INSUFFICIENT_STOCK below 0, and then nothing of the call happens. */
  @Patch('variants/:id')
  @ApiZodBody(variantPatch)
  @TenantResource('variant', { exampleBody: { sellableQty: 1 }, exampleHeaders: { 'If-Match': '"1"' } })
  @RequirePermission('catalog.manage')
  async patchVariant(
    @Auth() auth: AuthContext,
    @Param('id', ParseUUIDPipe) id: string,
    @Body() body: unknown,
    @Headers('if-match') ifMatch: string | undefined,
    @Res({ passthrough: true }) res: Response,
  ) {
    const b = parseInput(variantPatch, body);
    const v = await this.updateVariant.execute(auth, id, requireIfMatch(ifMatch), { ...b, price: b.price === undefined ? undefined : Money.parse(b.price) });
    setEtag(res, v.version);
    return v;
  }
}
