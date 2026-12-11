import { createHash } from 'node:crypto';

/**
 * Carrier-facing types (INTEGRATION_SPECIFICATION §3). Pure. Money crosses this boundary as a
 * decimal string of whole đồng, exactly the frozen `final_cod` of the export item.
 */
export type CarrierCode = 'GHN' | 'GHTK';

export interface CarrierOrderDraft {
  /** Our stable code for the order at the carrier: the same on every retry (INTEGRATION §3 step 3). */
  clientOrderCode: string;
  recipient: { name: string; phone: string; addressLine: string; wardCode: string; wardName: string; provinceCode: string; provinceName: string };
  items: { name: string; quantity: number }[];
  /** Frozen final COD (DB-6: what we send must equal order_export_items.final_cod). */
  codAmount: string;
  merchandiseValue: string;
  note: string;
  service: string;
}

export interface CarrierOrderRef {
  waybill: string;
  clientOrderCode: string;
}

export type CarrierCreateResult =
  | { kind: 'SUCCEEDED'; ref: CarrierOrderRef; codAccepted: string }
  | { kind: 'REJECTED'; code: string; message: string }
  | { kind: 'FAILED'; code: string; retryable: boolean }
  | { kind: 'UNKNOWN'; reason: 'TIMEOUT' | 'NETWORK' | 'MALFORMED' };

export type CarrierLookupResult = { kind: 'FOUND'; ref: CarrierOrderRef; codAccepted: string } | { kind: 'ABSENT' } | { kind: 'UNAVAILABLE' };

export interface CarrierCapabilities {
  idempotencyKey: boolean;
  lookupByClientCode: boolean;
  cancel: boolean;
  label: boolean;
  webhook: boolean;
  codReadback: boolean;
  /** A carrier-supported way to ask the delivery hub to follow up a stalled shipment (9.5). */
  followUp: boolean;
  /**
   * E-4 (ADR-016 Y-1, Z-1, O-09; 11.B.8a): the adapter declares, verified for this carrier, that an explicit "no such
   * order" answer to a lookup by client code proves the request was not accepted, once `visibilityDelayMs` has passed
   * since the send. Null = no verified declaration: an ABSENT answer is not evidence and goes to MANUAL_RECONCILIATION.
   * Only the simulator declares one (founder decision 11.B.8 Q2); no real carrier has a verified declaration today.
   */
  absenceProof: { visibilityDelayMs: number } | null;
  /**
   * W-1 (11.B.8a): the failure codes the adapter proves happened before the request could reach the carrier, so an
   * immediate resend is safe. Every other failure is possibly accepted: UNKNOWN, marked, looked up. Empty for every
   * adapter today (founder decision 11.B.8 Q3); an entry needs its own decision and its own test.
   */
  preSendErrors: readonly string[];
}

export interface DraftIssue {
  field: string;
  code: string;
}

/** `LSC-{tenant 8 hex}-{export item 12 hex}`: unique per shop and item, stable across retries. */
export function clientOrderCode(tenantId: string, exportItemId: string): string {
  const hex = (s: string) => s.replace(/-/g, '').toLowerCase();
  return `LSC-${hex(tenantId).slice(0, 8)}-${hex(exportItemId).slice(0, 12)}`.toUpperCase();
}

export function draftHash(d: CarrierOrderDraft): string {
  return createHash('sha256').update(JSON.stringify([d.clientOrderCode, d.recipient, d.items, d.codAmount, d.merchandiseValue, d.note, d.service])).digest('hex');
}

const PHONE = /^0\d{9}$/;
const AMOUNT = /^\d{1,19}$/;

/** Checks every carrier needs; adapters add their own rules on top. */
export function baseDraftIssues(d: CarrierOrderDraft, codMax: bigint): DraftIssue[] {
  const out: DraftIssue[] = [];
  const req = (field: string, v: string) => {
    if (v.trim() === '') out.push({ field, code: 'REQUIRED' });
  };
  req('recipient.name', d.recipient.name);
  req('recipient.addressLine', d.recipient.addressLine);
  req('recipient.wardCode', d.recipient.wardCode);
  req('recipient.provinceCode', d.recipient.provinceCode);
  if (!PHONE.test(d.recipient.phone)) out.push({ field: 'recipient.phone', code: 'PHONE_INVALID' });
  if (d.items.length === 0 || d.items.some((i) => !Number.isInteger(i.quantity) || i.quantity < 1)) out.push({ field: 'items', code: 'ITEMS_INVALID' });
  if (!AMOUNT.test(d.codAmount)) out.push({ field: 'codAmount', code: 'AMOUNT_INVALID' });
  else if (BigInt(d.codAmount) > codMax) out.push({ field: 'codAmount', code: 'COD_ABOVE_CARRIER_MAX' });
  if (!AMOUNT.test(d.merchandiseValue)) out.push({ field: 'merchandiseValue', code: 'AMOUNT_INVALID' });
  return out;
}
