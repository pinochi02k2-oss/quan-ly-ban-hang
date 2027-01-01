import { describe, expect, it } from 'vitest';
import type { AuthContext } from '../src/shared/domain/auth-context';
import { AppError } from '../src/shared/application/errors';
import { ResolveReviewItem } from '../src/modules/live/application/use-cases';

/**
 * 11.F part 1 (ADR-016 §3.3 point 7) without a database: which variants a review item accepts, and what the answer
 * holds. The same rules through the API and PostgreSQL are in review-candidates.test.ts.
 */
type Args = ConstructorParameters<typeof ResolveReviewItem>;

const PRODUCT_OF: Record<string, string> = { red: 'p-a12', blue: 'p-a12', b7: 'p-b7', outside: 'p-c1' };
const LINEUP = ['p-a12', 'p-b7'];

/** ResolveReviewItem over stand-ins. `writes` lists everything that would have changed. */
function useCase(parseResult: unknown, o: { kind?: string; parseStatus?: string; status?: string; orderLine?: { ok: false; reason: string } } = {}) {
  const writes: string[] = [];
  let status = o.status ?? 'OPEN';
  const comment = () => ({ id: 'c-1', livestreamId: 'live-1', parseStatus: status === 'RESOLVED' ? 'ORDERED' : (o.parseStatus ?? 'NEEDS_REVIEW'), parseResult, authorName: 'Lan Nguyễn', rawText: 'A12 0901234567', authorPlatformId: 'psid-1', customerId: 'cus-1', orderItemId: 'oi-1' });
  const live = {
    getReview: async () => ({ id: 'r-1', kind: o.kind ?? 'COMMENT_PARSE', commentId: 'c-1', reasons: ['VARIANT_AMBIGUOUS'], status, resolution: { note: 'gọi 0901234567' }, resolvedBy: 'u', resolvedAt: null, createdAt: new Date(0) }),
    getComment: async () => comment(),
    lineup: async (_t: unknown, livestreamId: string) => (livestreamId === 'live-1' ? LINEUP : []).map((productId, i) => ({ id: `l-${i}`, liveCode: `X${i}`, productId })),
    closeReview: async (_t: unknown, _id: string, p: { status: string }) => {
      status = p.status;
      writes.push(`close ${p.status}`);
    },
    setParse: async () => void writes.push('parse'),
  };
  const processor = {
    lockLive: async () => ({ id: 'live-1', status: 'ENDED' }),
    orderLine: async (_t: unknown, _a: unknown, _l: unknown, _c: unknown, line: { variantId: string }) => {
      if (o.orderLine) return o.orderLine;
      writes.push(`line ${line.variantId}`);
      return { ok: true, item: { id: 'i-1', status: 'ACTIVE' }, order: { id: 'o-1', isNew: false } };
    },
    laterOrderLine: async (_t: unknown, _a: unknown, _l: unknown, _c: unknown, reviewItemId: string, line: { variantId: string }) => {
      if (o.orderLine) return o.orderLine;
      writes.push(`new order for ${reviewItemId}: ${line.variantId}`);
      return { ok: true, item: { id: 'i-2', status: 'ACTIVE' }, order: { id: 'o-2', isNew: true } };
    },
  };
  const catalog = { getVariant: async (_t: unknown, id: string) => (PRODUCT_OF[id] ? { id, productId: PRODUCT_OF[id], status: 'active' } : undefined) };
  const run = new ResolveReviewItem(
    { inTenant: (_s: unknown, fn: (t: unknown) => unknown) => fn({}) } as unknown as Args[0],
    live as unknown as Args[1],
    processor as unknown as Args[2],
    { record: async (_t: unknown, r: { action: string }) => void writes.push(`audit ${r.action}`) } as unknown as Args[3],
    catalog as unknown as Args[4],
  );
  const auth = { tenantId: 't', userId: 'u' } as unknown as AuthContext;
  const choose = async (variantId: string, more: { newOrder?: boolean; note?: string } = {}) => {
    try {
      return { ok: await run.execute(auth, 'r-1', { action: 'CREATE_ITEM', variantId, quantity: 1, ...more }) };
    } catch (e) {
      if (!(e instanceof AppError)) throw e;
      return { code: e.code, details: e.details };
    }
  };
  return { writes, choose, dismiss: () => run.execute(auth, 'r-1', { action: 'DISMISS', note: null }) };
}

const review = (candidateVariantIds: unknown) => ({ parser: 'RULES-1', kind: 'REVIEW', reasons: ['VARIANT_AMBIGUOUS'], candidateVariantIds });
const refused = (allowed: string) => ({ code: 'REVIEW_VARIANT_NOT_ALLOWED', details: { allowed } });

describe('variants a review item accepts (11.F part 1, no database)', () => {
  it('RVW-01 with candidates, only they are accepted; a refusal writes nothing', async () => {
    for (const other of ['blue', 'b7', 'outside', 'unknown']) {
      const u = useCase(review(['red']));
      expect(await u.choose(other), other).toEqual(refused('CANDIDATES'));
      expect(u.writes).toEqual([]);
    }
    expect(await useCase(review(['red'])).choose('RED'), 'an id in capitals is the same id').toHaveProperty('ok');
    const u = useCase(review(['red']));
    expect(await u.choose('red')).toHaveProperty('ok');
    expect(u.writes).toEqual(['line red', 'close RESOLVED', 'audit review.resolved']);
  });

  it.each([
    ['an empty list', review([])],
    ['no parse result (a comment outside the live)', null],
    ['a sure parse whose line was refused', { kind: 'ORDER', variantId: 'red', quantity: 1 }],
    ['an unreadable list', review('red')],
    ['a list with something else than ids', review(['red', 5])],
  ])('RVW-01, RVW-07 with %s the lineup of the livestream decides', async (_name, result) => {
    for (const inside of ['red', 'blue', 'b7']) expect(await useCase(result).choose(inside), inside).toHaveProperty('ok');
    for (const other of ['outside', 'unknown']) {
      const u = useCase(result);
      expect(await u.choose(other), other).toEqual(refused('LINEUP'));
      expect(u.writes).toEqual([]);
    }
  });

  it('the state of the item is checked first, and an allowed variant can still be refused by the order', async () => {
    expect(await useCase(review(['red']), { status: 'DISMISSED' }).choose('blue')).toMatchObject({ code: 'REVIEW_ALREADY_CLOSED' });
    expect(await useCase(review(['red']), { kind: 'COMMENT_EDITED' }).choose('blue')).toMatchObject({ code: 'REVIEW_NOT_ORDERABLE' });
    expect(await useCase(review(['red']), { orderLine: { ok: false, reason: 'VARIANT_NOT_SELLABLE' } }).choose('red')).toMatchObject({ code: 'VARIANT_NOT_SELLABLE' });
  });

  it('CHG-36 a new order takes the same variants, also for an edited comment; contact data in its reason is refused before anything is read', async () => {
    const NEW = { newOrder: true, note: 'khách nhắn thêm' };
    const u = useCase(review(['red']));
    expect(await u.choose('blue', NEW)).toEqual(refused('CANDIDATES'));
    expect(await u.choose('red', { ...NEW, note: 'gọi 0901234567' })).toMatchObject({ code: 'CONTACT_DATA_IN_NOTE' });
    expect(u.writes).toEqual([]);
    expect(await u.choose('red', NEW)).toHaveProperty('ok');
    expect(u.writes).toEqual(['new order for r-1: red', 'close RESOLVED', 'audit review.resolved']);
    expect(await useCase(null, { kind: 'COMMENT_EDITED', parseStatus: 'ORDERED' }).choose('b7', NEW)).toHaveProperty('ok');
    expect(await useCase(null, { kind: 'COMMENT_EDITED', parseStatus: 'ORDERED' }).choose('outside', NEW)).toEqual(refused('LINEUP'));
    expect(await useCase(null, { parseStatus: 'ORDERED' }).choose('b7', NEW), 'the comment has its line').toMatchObject({ code: 'REVIEW_NOT_ORDERABLE' });
    expect(await useCase(null, { orderLine: { ok: false, reason: 'ORDER_TAKES_GOODS' } }).choose('b7', NEW)).toMatchObject({ code: 'ORDER_TAKES_GOODS' });
  });

  it('RVW-06 the answer names ids and states only: no buyer name, comment text, phone number or note', async () => {
    const resolved = (await useCase(review(['red'])).choose('red')).ok!;
    expect(resolved).toEqual({
      id: 'r-1',
      kind: 'COMMENT_PARSE',
      status: 'RESOLVED',
      createdAt: new Date(0),
      resolvedAt: null,
      comment: { id: 'c-1', parseStatus: 'ORDERED', customerId: 'cus-1', orderItemId: 'oi-1' },
      order: { id: 'o-1', isNew: false },
    });
    const note = 'Lan nhắn thêm A12';
    const later = (await useCase(review(['red'])).choose('red', { newOrder: true, note })).ok!;
    expect(later.order).toEqual({ id: 'o-2', isNew: true });
    expect(JSON.stringify(later)).not.toMatch(/Lan|A12/);
    expect(JSON.stringify(await useCase(null).dismiss())).not.toMatch(/Lan|0901234567|A12|psid/);
  });
});
