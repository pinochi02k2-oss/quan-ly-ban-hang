import { splitCsv, stripBom } from '../../../shared/domain/csv';
import { Money } from '../../../shared/domain/money';

/**
 * Carrier COD remittance statement, format GENERIC_CSV. Pure. Columns are matched without accents or case:
 * the waybill and the COD the carrier collected are required; the fee it deducted and the net it paid are
 * optional (one is derived from the other when only one is given; both given must agree).
 */
export interface RemittanceRow {
  lineNo: number;
  waybill: string;
  collected: string;
  fee: string;
}

export interface InvalidRemittanceRow {
  lineNo: number;
  waybill: string;
  reason: string;
}

export class RemittanceFileError extends Error {
  constructor(readonly code: 'EMPTY_FILE' | 'MISSING_COLUMNS', readonly missing: string[] = []) {
    super(code);
    this.name = 'RemittanceFileError';
  }
}

const fold = (s: string) =>
  s
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .replace(/đ/gi, 'd')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, ' ')
    .trim();

const WAYBILL = ['ma van don', 'van don', 'waybill', 'ma vd'];
const COLLECTED = ['tien thu ho', 'tien thu ho cod', 'so tien thu ho', 'cod', 'cod da thu'];
const FEE = ['phi', 'tong phi', 'phi dich vu', 'fee'];
const NET = ['thuc nhan', 'so tien chuyen', 'tien chuyen tra', 'net'];
const AMOUNT = /^\d{1,19}$/;
const clean = (s: string) => s.replace(/[.,\s₫đ]/gi, '').trim();

export function parseRemittanceCsv(text: string): { rows: RemittanceRow[]; invalid: InvalidRemittanceRow[] } {
  const [header, ...body] = splitCsv(stripBom(text));
  if (!header || body.length === 0) throw new RemittanceFileError('EMPTY_FILE');
  const names = header.map(fold);
  const col = (aliases: string[]) => names.findIndex((n) => aliases.includes(n));
  const wb = col(WAYBILL);
  const cod = col(COLLECTED);
  const fee = col(FEE);
  const net = col(NET);
  const missing = [...(wb < 0 ? ['Ma van don'] : []), ...(cod < 0 ? ['Tien thu ho'] : [])];
  if (missing.length > 0) throw new RemittanceFileError('MISSING_COLUMNS', missing);
  const rows: RemittanceRow[] = [];
  const invalid: InvalidRemittanceRow[] = [];
  body.forEach((cells, n) => {
    const lineNo = n + 2;
    const waybill = (cells[wb] ?? '').trim();
    const c = clean(cells[cod] ?? '');
    const f = fee >= 0 ? clean(cells[fee] ?? '') : '';
    const t = net >= 0 ? clean(cells[net] ?? '') : '';
    if (!/^[A-Za-z0-9._-]{4,40}$/.test(waybill)) return invalid.push({ lineNo, waybill, reason: 'WAYBILL_INVALID' });
    if (!AMOUNT.test(c)) return invalid.push({ lineNo, waybill, reason: 'COLLECTED_INVALID' });
    if ((f !== '' && !AMOUNT.test(f)) || (t !== '' && !AMOUNT.test(t))) return invalid.push({ lineNo, waybill, reason: 'FEE_OR_NET_INVALID' });
    const collected = BigInt(c);
    const feeValue = f !== '' ? BigInt(f) : t !== '' ? collected - BigInt(t) : 0n;
    if (f !== '' && t !== '' && collected - BigInt(f) !== BigInt(t)) return invalid.push({ lineNo, waybill, reason: 'NET_DOES_NOT_ADD_UP' });
    if (feeValue < 0n) return invalid.push({ lineNo, waybill, reason: 'NET_ABOVE_COLLECTED' });
    // A fee above the COD collected cannot be settled from this line; a person looks at it (no guessing).
    if (feeValue > collected) return invalid.push({ lineNo, waybill, reason: 'FEE_ABOVE_COLLECTED' });
    rows.push({ lineNo, waybill, collected: collected.toString(), fee: feeValue.toString() });
  });
  return { rows, invalid };
}

export type RemittanceComparison = { outcome: 'MATCHED' | 'SHORT' | 'OVER'; difference: string };

/** Collected vs expected COD, exactly (Money, never floats). Fees play no part. */
export function compareCod(expected: string, collected: string): RemittanceComparison {
  const d = Money.parse(collected).subtract(Money.parse(expected));
  return { outcome: d.isZero() ? 'MATCHED' : d.isNegative() ? 'SHORT' : 'OVER', difference: d.toString() };
}
