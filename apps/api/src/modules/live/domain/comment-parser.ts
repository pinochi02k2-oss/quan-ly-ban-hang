/**
 * Rule-based comment parser (FR-CMT-5, AUTOMATION_WORKFLOWS §1). Pure and deterministic: no I/O,
 * no clock, no AI. It proposes at most ONE order line per comment (🔒 one comment → one item);
 * anything uncertain becomes REVIEW with reason codes, never a guess.
 *
 * Understands, for Vietnamese live selling:
 *  - live codes from the lineup: "A12", "a12", "#A12", "A 12" is NOT a code (avoid false positives)
 *  - quantity: "x2", "*2", "sl 2", "SL:2", "2 cái/chiếc/bộ/đôi/sp", "lấy 2"
 *  - variant attributes by value, accent-insensitive: "size M", "M", "đỏ", "do", "xanh"
 *  - a Vietnamese mobile number anywhere in the text (returned, never applied automatically)
 *  - cancel words ("hủy", "huỷ", "bỏ", "không lấy") → review, never an automatic change
 */

export interface LineupVariant {
  variantId: string;
  /** e.g. { color: "Đỏ", size: "M" } */
  attributes: Readonly<Record<string, string>>;
}
export interface LineupEntry {
  liveCode: string;
  productId: string;
  variants: readonly LineupVariant[];
}

export type ReviewReason =
  | 'UNKNOWN_CODE'
  | 'MULTIPLE_ITEMS'
  | 'VARIANT_AMBIGUOUS'
  | 'VARIANT_NOT_FOUND'
  | 'QUANTITY_UNUSUAL'
  | 'CANCEL_REQUEST'
  | 'NO_SELLABLE_VARIANT';

export type ParseResult =
  | { kind: 'ORDER'; liveCode: string; productId: string; variantId: string; quantity: number; phone: string | null }
  | { kind: 'NO_INTENT'; phone: string | null }
  | { kind: 'REVIEW'; reasons: ReviewReason[]; liveCodes: string[]; quantity: number | null; phone: string | null; candidateVariantIds: string[] };

export const PARSER_VERSION = 'RULES-1' as const;
/** Quantities above this are plausible typos ("A12 x20" vs "A12 x2") and go to review. */
export const MAX_AUTO_QUANTITY = 10;

/** Lowercase, NFC, Vietnamese accents removed (đ → d), punctuation → spaces. */
export function fold(s: string): string {
  return s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/g, 'd')
    .replace(/Đ/g, 'D')
    .toLowerCase();
}

const PURCHASE_WORDS = /\b(chot|lay|mua|dat|order|ib|inbox)\b/;
const CANCEL_WORDS = /\b(huy|bo|khong lay|ko lay|k lay|cancel)\b/;
const CODE_LIKE = /(?:^|[^a-z0-9])#?([a-z]{1,3}\d{1,4})(?![a-z0-9])/g;
export const QTY_PATTERNS = [
  /(?:^|[^a-z0-9])[x*](\d{1,4})(?![0-9])/, // x2, *2
  /\bsl\s*[:=]?\s*(\d{1,4})\b/, // sl 2, sl:2
  /\b(\d{1,4})\s*(?:cai|chiec|bo|doi|sp|san pham|cap|hop)\b/, // 2 cái
  /\blay\s+(\d{1,4})\b/, // lấy 2
];

function extractPhone(text: string): string | null {
  const compact = text.replace(/[\s.\-()]/g, '');
  const m = /(?:\+?84|0)([35789]\d{8})(?!\d)/.exec(compact);
  return m ? `0${m[1]}` : null;
}

function extractQuantity(folded: string): number | null {
  for (const p of QTY_PATTERNS) {
    const m = p.exec(folded);
    if (m?.[1]) return Number(m[1]);
  }
  return null;
}

/** Whole-word, accent-insensitive presence of an attribute value in the comment. */
function mentions(foldedText: string, value: string): boolean {
  const v = fold(value).trim();
  if (!v) return false;
  const escaped = v.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  return new RegExp(`(?:^|[^a-z0-9])${escaped}(?![a-z0-9])`).test(foldedText);
}

export function parseComment(text: string, lineup: readonly LineupEntry[]): ParseResult {
  const raw = text.normalize('NFC');
  const folded = fold(raw);
  const phone = extractPhone(raw);
  const byCode = new Map(lineup.map((e) => [e.liveCode.toLowerCase(), e]));

  const codeLike = [...folded.matchAll(CODE_LIKE)].map((m) => m[1]!).filter(Boolean);
  const known = [...new Set(codeLike.filter((c) => byCode.has(c)))];
  const unknown = codeLike.filter((c) => !byCode.has(c));
  const quantity = extractQuantity(folded);
  const cancel = CANCEL_WORDS.test(folded);
  const purchase = PURCHASE_WORDS.test(folded);
  const review = (reasons: ReviewReason[], candidateVariantIds: string[] = []): ParseResult => ({
    kind: 'REVIEW',
    reasons,
    liveCodes: known.map((c) => byCode.get(c)!.liveCode),
    quantity,
    phone,
    candidateVariantIds,
  });

  if (known.length === 0) {
    if (cancel && codeLike.length > 0) return review(['CANCEL_REQUEST']);
    // A code-like token with a purchase word is probably a wrong or unannounced code.
    if (unknown.length > 0 && purchase) return review(['UNKNOWN_CODE']);
    return { kind: 'NO_INTENT', phone };
  }
  if (cancel) return review(['CANCEL_REQUEST']);
  if (known.length > 1) return review(['MULTIPLE_ITEMS']);

  const entry = byCode.get(known[0]!)!;
  const reasons: ReviewReason[] = [];
  if (quantity !== null && (quantity < 1 || quantity > MAX_AUTO_QUANTITY)) reasons.push('QUANTITY_UNUSUAL');

  let candidates = entry.variants;
  if (candidates.length === 0) return review(['NO_SELLABLE_VARIANT']);
  if (candidates.length > 1) {
    // Keep the variants every mentioned attribute value agrees with.
    const scored = candidates.map((v) => ({ v, hits: Object.values(v.attributes).filter((val) => mentions(folded, val)).length }));
    const best = Math.max(...scored.map((s) => s.hits));
    candidates = best === 0 ? candidates : scored.filter((s) => s.hits === best).map((s) => s.v);
    if (best === 0) reasons.push('VARIANT_AMBIGUOUS');
    else if (candidates.length > 1) reasons.push('VARIANT_AMBIGUOUS');
  }
  if (reasons.length > 0) return review(reasons, candidates.map((v) => v.variantId));
  return { kind: 'ORDER', liveCode: entry.liveCode, productId: entry.productId, variantId: candidates[0]!.variantId, quantity: quantity ?? 1, phone };
}
