import { z } from 'zod';
import { Money } from '../../../shared/domain/money';
import type { PiiCipher } from '../../../shared/application/pii';
import type { Address, HeldContent, Line, Part, Proposal } from '../domain/change';

/**
 * How a request keeps its content: `before` and `proposed` hold goods and money in clear, and one sealed text each holds the address and
 * the notes (11.E-B11). Whether a part is in the request at all, `parts` and `undoParts` say.
 */
const money = z.string().transform((s) => Money.parse(s));
const step = z.object({ from: money, to: money });
const good = z.object({ itemId: z.string(), sku: z.string(), name: z.string(), unitPrice: money });

const beforeText = z.object({
  /** The order was changed in no other way since it was sent, as far as LSC knows. */
  exact: z.boolean(),
  /** Where each part was read: the order as it was, an earlier request that the carrier did not carry out, or UNKNOWN. */
  basis: z.object({ ADDRESS: z.string(), NOTES: z.string(), GOODS: z.string(), MONEY: z.string() }),
  goods: z.array(good.extend({ quantity: z.number().int() })),
  money: z.object({ shippingFee: money, orderDiscount: money, lineDiscounts: z.array(z.object({ itemId: z.string(), lineDiscount: money })) }),
});
const proposedText = z.object({
  goods: z.array(good.extend({ from: z.number().int(), to: z.number().int() })).optional(),
  money: z.object({ shippingFee: step.optional(), orderDiscount: step.optional(), lineDiscounts: z.array(step.extend({ itemId: z.string() })) }).optional(),
});
const address: z.ZodType<Address> = z.object({
  addressId: z.string(),
  recipientName: z.string(),
  phone: z.string(),
  provinceCode: z.string(),
  districtCode: z.string().nullable(),
  wardCode: z.string(),
  line: z.string(),
});
const sealedText = z.object({ address: address.nullable(), notes: z.string().nullable() });
type Personal = z.infer<typeof sealedText>;

export interface BeforeView extends Personal {
  goods: z.output<typeof beforeText>['goods'];
  money: z.output<typeof beforeText>['money'];
}
/** A part that the request does not touch is missing. */
export interface ChangeView extends z.output<typeof proposedText> {
  address?: Address;
  notes?: string | null;
}

const FIELD = 'order_change.content';
const seal = (pii: PiiCipher, tenantId: string, p: Personal) => pii.seal(tenantId, FIELD, JSON.stringify(p));
const open = (pii: PiiCipher, tenantId: string, sealed: string | null): Personal => (sealed === null ? { address: null, notes: null } : sealedText.parse(JSON.parse(pii.open(tenantId, FIELD, sealed))));

/** The two texts and the two sealed texts for the table. `lines` are those of the order, for names and prices. */
export function storeContent(pii: PiiCipher, tenantId: string, p: { held: HeldContent; basis: Record<Part, string>; exact: boolean; proposal: Proposal; lines: readonly Line[] }) {
  const line = (itemId: string) => p.lines.find((l) => l.itemId === itemId)!;
  const named = (itemId: string) => {
    const { sku, name, unitPrice } = line(itemId);
    return { itemId, sku, name, unitPrice };
  };
  const { goods, money: m } = p.proposal;
  const before: z.output<typeof beforeText> = {
    exact: p.exact,
    basis: p.basis,
    goods: p.held.GOODS.map((g) => ({ ...named(g.itemId), quantity: g.quantity })),
    money: {
      shippingFee: p.held.MONEY.shippingFee,
      orderDiscount: p.held.MONEY.orderDiscount,
      // A line that LSC has taken out and the parcel still holds keeps its discount on the line itself.
      lineDiscounts: p.held.GOODS.map(({ itemId }) => ({ itemId, lineDiscount: p.held.MONEY.lines.find((l) => l.itemId === itemId)?.discount ?? line(itemId).lineDiscount })),
    },
  };
  const proposed: z.output<typeof proposedText> = {
    ...(goods ? { goods: goods.map((g) => ({ ...named(g.itemId), from: g.from, to: g.to })) } : {}),
    ...(m ? { money: { ...(m.shippingFee ? { shippingFee: m.shippingFee } : {}), ...(m.orderDiscount ? { orderDiscount: m.orderDiscount } : {}), lineDiscounts: m.lines ?? [] } } : {}),
  };
  return {
    before,
    proposed,
    beforeEnc: seal(pii, tenantId, { address: p.held.ADDRESS, notes: p.held.NOTES }),
    proposedEnc: seal(pii, tenantId, { address: p.proposal.address ?? null, notes: p.proposal.notes ?? null }),
  };
}

/** The content of a request as the table has it. The sealed texts are null once the buyer has been erased. */
export interface StoredContent {
  before: unknown;
  beforeEnc: string | null;
  proposed: unknown;
  proposedEnc: string | null;
  parts: readonly string[];
  undoParts: readonly string[];
}

export function readBefore(pii: PiiCipher, tenantId: string, r: StoredContent): { exact: boolean; basis: Record<Part, string>; content: BeforeView } {
  const { exact, basis, ...clear } = beforeText.parse(r.before);
  return { exact, basis, content: { ...open(pii, tenantId, r.beforeEnc), ...clear } };
}

export function readChange(pii: PiiCipher, tenantId: string, r: StoredContent): ChangeView {
  const personal = open(pii, tenantId, r.proposedEnc);
  const has = (part: Part) => r.proposedEnc !== null && [...r.parts, ...r.undoParts].includes(part);
  return { ...(has('ADDRESS') && personal.address ? { address: personal.address } : {}), ...(has('NOTES') ? { notes: personal.notes } : {}), ...proposedText.parse(r.proposed) };
}

/** What a request kept as "before", as the rules see it. */
export const heldOf = ({ address: ADDRESS, notes: NOTES, goods, money: m }: BeforeView): HeldContent => ({
  ADDRESS,
  NOTES,
  GOODS: goods.map(({ itemId, quantity }) => ({ itemId, quantity })),
  MONEY: { shippingFee: m.shippingFee, orderDiscount: m.orderDiscount, lines: m.lineDiscounts.map((l) => ({ itemId: l.itemId, discount: l.lineDiscount })) },
});
