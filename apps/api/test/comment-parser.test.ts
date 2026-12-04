import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { MAX_AUTO_QUANTITY, parseComment, type LineupEntry } from '../src/modules/live/domain/comment-parser';

const lineup: LineupEntry[] = [
  {
    liveCode: 'A12',
    productId: 'p-a12',
    variants: [
      { variantId: 'do-m', attributes: { color: 'Đỏ', size: 'M' } },
      { variantId: 'do-l', attributes: { color: 'Đỏ', size: 'L' } },
      { variantId: 'xanh-m', attributes: { color: 'Xanh', size: 'M' } },
    ],
  },
  { liveCode: 'B7', productId: 'p-b7', variants: [{ variantId: 'b7', attributes: {} }] },
];
const RUNS = { numRuns: 10_000 };

describe('rule-based comment parser (FR-CMT-5, RULES-1)', () => {
  it.each([
    ['chốt A12 đỏ size M', 'do-m', 1],
    ['a12 do m x2', 'do-m', 2],
    ['xanh m A12', 'xanh-m', 1],
    ['B7', 'b7', 1],
    ['b7 sl 3', 'b7', 3],
    ['lấy 2 cái B7', 'b7', 2],
    ['#B7 *2', 'b7', 2],
  ])('PRS-01 %j → %s × %i', (text, variantId, quantity) => {
    expect(parseComment(text, lineup)).toMatchObject({ kind: 'ORDER', variantId, quantity });
  });

  it.each([
    ['A12', 'VARIANT_AMBIGUOUS'],
    ['A12 đỏ', 'VARIANT_AMBIGUOUS'],
    ['A12 B7', 'MULTIPLE_ITEMS'],
    ['hủy B7', 'CANCEL_REQUEST'],
    ['không lấy B7 nữa', 'CANCEL_REQUEST'],
    ['B7 x20', 'QUANTITY_UNUSUAL'],
    ['chốt C99', 'UNKNOWN_CODE'],
  ])('PRS-02 uncertain %j → review (%s), never a guess', (text, reason) => {
    const r = parseComment(text, lineup);
    expect(r.kind).toBe('REVIEW');
    expect(r.kind === 'REVIEW' && r.reasons).toContain(reason);
  });

  it('PRS-03 chit-chat and spaced codes are not orders', () => {
    for (const t of ['đẹp quá shop ơi', 'A 12 đỏ M', 'ship về Hà Nội bao lâu', '😍😍😍']) expect(parseComment(t, lineup).kind).toBe('NO_INTENT');
  });

  it('PRS-04 a phone number is extracted (normalized) but never decides the order', () => {
    expect(parseComment('B7 0912 345 678', lineup)).toMatchObject({ kind: 'ORDER', variantId: 'b7', phone: '0912345678' });
    expect(parseComment('sđt +84 987.654.321 nha', lineup)).toMatchObject({ kind: 'NO_INTENT', phone: '0987654321' });
  });

  it('PRS-05 never throws, and is deterministic, for any text (property, 10k runs)', () => {
    fc.assert(
      fc.property(fc.string({ unit: 'grapheme', maxLength: 200 }), (text) => {
        const a = parseComment(text, lineup);
        expect(parseComment(text, lineup)).toEqual(a);
      }),
      RUNS,
    );
  });

  it('PRS-06 an ORDER always names a lineup variant with a sane quantity (property, 10k runs)', () => {
    const word = fc.constantFrom('A12', 'a12', 'B7', 'b7', 'đỏ', 'do', 'xanh', 'M', 'L', 'size', 'x2', 'x3', 'sl', '2', 'cái', 'chốt', 'hủy', 'C99', '0912345678', '!', '😍');
    const ids = new Set(lineup.flatMap((l) => l.variants.map((v) => v.variantId)));
    fc.assert(
      fc.property(fc.array(word, { maxLength: 8 }), (words) => {
        const r = parseComment(words.join(' '), lineup);
        if (r.kind === 'ORDER') {
          expect(ids.has(r.variantId)).toBe(true);
          expect(r.quantity).toBeGreaterThanOrEqual(1);
          expect(r.quantity).toBeLessThanOrEqual(MAX_AUTO_QUANTITY);
          expect(words.some((w) => /^(huy|hủy)$/i.test(w))).toBe(false); // a cancel word never orders
        }
      }),
      RUNS,
    );
  });
});
