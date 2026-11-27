import type { Money } from '../../../shared/domain/money';

/**
 * The only way the system writes spreadsheets (ADR-012). Cells are typed, so the adapter — not the
 * caller — decides how each kind is written safely (EXCEL_EXPORT_SPECIFICATION §5):
 *  - text: always a text cell (phones and references keep leading zeros), formula-injection safe, NFC;
 *  - multiline: text with line breaks, wrapped;
 *  - money: an exact integer number cell formatted `#,##0` (never computed here — values come frozen);
 *  - integer: a plain number (row numbers, quantities).
 */
export type Cell =
  | { kind: 'text'; value: string }
  | { kind: 'multiline'; value: string }
  | { kind: 'money'; value: Money }
  | { kind: 'integer'; value: number }
  | { kind: 'empty' };

export interface SheetSpec {
  name: string;
  /** Optional lines above the table (shop, batch, version, hash…). Written as bold text rows. */
  headerBlock?: string[];
  columns: { title: string; width: number }[];
  rows: Cell[][];
  /** Freeze everything above the first data row, add an autofilter on the table, protect the sheet. */
  freezeHeader?: boolean;
  autoFilter?: boolean;
  /** Sheet protection without a password: a deterrent against accidental edits, not security. */
  protect?: boolean;
}

export interface WorkbookSpec {
  sheets: SheetSpec[];
  /** Shown as the first header line of every sheet when set (EXP-11). */
  simulatedBanner?: boolean;
}

export const SIMULATED_BANNER = 'DỮ LIỆU MÔ PHỎNG — SIMULATED — NOT REAL';

export abstract class ExcelWriter {
  /** The exact .xlsx bytes; the caller hashes and stores them (EXP-07). */
  abstract write(spec: WorkbookSpec): Promise<Buffer>;
}

/** Excel sheet names: ≤ 31 chars, none of : \ / ? * [ ]. */
export function isValidSheetName(name: string): boolean {
  return name.length >= 1 && name.length <= 31 && !/[:\\/?*[\]]/.test(name);
}
