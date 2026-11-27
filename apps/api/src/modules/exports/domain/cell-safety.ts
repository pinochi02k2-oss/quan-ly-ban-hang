import type { Money } from '../../../shared/domain/money';

/**
 * Cell safety for exported spreadsheets (EXCEL_EXPORT_SPECIFICATION §5). Pure.
 *  - Formula injection (CSV/Excel "DDE"): text starting with = + - @ TAB CR gets a leading apostrophe,
 *    so spreadsheet apps show it as text instead of evaluating it.
 *  - Unicode NFC for Vietnamese; XML-illegal control characters removed (line breaks kept for
 *    multi-line cells).
 *  - Money is written as an integer number only when the conversion from bigint is exact.
 */
const FORMULA_START = /^[=+\-@\t\r]/;
// Everything below U+0020 except TAB (\t) and LF (\n), plus U+FFFE/U+FFFF: not allowed in XML text.
const ILLEGAL = /[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/g;

export function safeText(value: string): string {
  const clean = value.normalize('NFC').replace(/\r\n?/g, '\n').replace(ILLEGAL, '');
  return FORMULA_START.test(clean) ? `'${clean}` : clean;
}

export class UnsafeMoneyCellError extends Error {
  constructor(value: string) {
    super(`money value ${value} cannot be written exactly as a spreadsheet number`);
    this.name = 'UnsafeMoneyCellError';
  }
}

/** Spreadsheet numbers are IEEE doubles: exact only below 2^53. VND amounts are far below; asserted anyway. */
export function moneyToCellNumber(m: Money): number {
  const s = m.toString();
  const n = Number(s);
  if (!Number.isSafeInteger(n) || String(n) !== s) throw new UnsafeMoneyCellError(s);
  return n;
}

export const MONEY_FORMAT = '#,##0';
