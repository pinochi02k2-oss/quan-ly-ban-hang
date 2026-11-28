import { splitCsv, stripBom } from '../../../shared/domain/csv';

/**
 * Carrier result file, format GENERIC_CSV (EXCEL_EXPORT_SPECIFICATION §7). Pure. The header row names the
 * columns, matched without accents or case: our order reference (the "Ma don hang" column of File B), the
 * carrier's waybill, and optionally the COD the carrier recorded. Other columns are ignored.
 */
export interface ResultRow {
  lineNo: number;
  orderRef: string;
  waybill: string;
  codReported: string | null;
}

export interface InvalidRow {
  lineNo: number;
  orderRef: string;
  waybill: string;
  reason: string;
}

export class ResultFileError extends Error {
  constructor(readonly code: 'EMPTY_FILE' | 'MISSING_COLUMNS', readonly missing: string[] = []) {
    super(code);
    this.name = 'ResultFileError';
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

const ORDER_REF = ['ma don hang', 'ma don', 'order ref', 'order reference', 'ma don cua shop'];
const WAYBILL = ['ma van don', 'van don', 'waybill', 'tracking code', 'ma vd'];
const COD = ['tien thu ho cod', 'tien thu ho', 'cod'];

const WAYBILL_FORMAT = /^[A-Za-z0-9._-]{4,40}$/;
const ORDER_REF_FORMAT = /^[A-Za-z0-9-]{4,40}$/;

export function parseResultCsv(text: string): { rows: ResultRow[]; invalid: InvalidRow[] } {
  const [header, ...body] = splitCsv(stripBom(text));
  if (!header || body.length === 0) throw new ResultFileError('EMPTY_FILE');
  const names = header.map(fold);
  const col = (aliases: string[]) => names.findIndex((n) => aliases.includes(n));
  const ref = col(ORDER_REF);
  const wb = col(WAYBILL);
  const cod = col(COD);
  const missing = [...(ref < 0 ? ['Ma don hang'] : []), ...(wb < 0 ? ['Ma van don'] : [])];
  if (missing.length > 0) throw new ResultFileError('MISSING_COLUMNS', missing);
  const rows: ResultRow[] = [];
  const invalid: InvalidRow[] = [];
  body.forEach((cells, n) => {
    const lineNo = n + 2;
    const orderRef = (cells[ref] ?? '').trim();
    const waybill = (cells[wb] ?? '').trim();
    const codRaw = cod >= 0 ? (cells[cod] ?? '').replace(/[.,\s₫đ]/gi, '').trim() : '';
    if (!ORDER_REF_FORMAT.test(orderRef)) return invalid.push({ lineNo, orderRef, waybill, reason: 'ORDER_REF_INVALID' });
    if (!WAYBILL_FORMAT.test(waybill)) return invalid.push({ lineNo, orderRef, waybill, reason: 'WAYBILL_INVALID' });
    if (codRaw !== '' && !/^\d{1,19}$/.test(codRaw)) return invalid.push({ lineNo, orderRef, waybill, reason: 'COD_INVALID' });
    rows.push({ lineNo, orderRef, waybill, codReported: codRaw === '' ? null : String(BigInt(codRaw)) });
  });
  return { rows, invalid };
}
