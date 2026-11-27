import { createHash } from 'node:crypto';
import { Money } from '../../../shared/domain/money';

/**
 * Bank-statement parser, format GENERIC_CSV (INTEGRATION_SPECIFICATION §5 `BankStatementParser`).
 * Bank-specific formats need real sample files from the founder; until then shops export or reshape
 * their statement into this layout:
 *
 *   date,amount,description,reference
 *   27/11/2026 10:15:02,"1.500.000",CHUYEN TIEN LSC 3F2A9C01B4,FT2633100123
 *
 * - date: ISO-8601, or dd/mm/yyyy [HH:mm[:ss]] in Vietnam time (UTC+7)
 * - amount: whole đồng; "." or "," thousands separators allowed; negative = debit (ignored)
 * - reference: the bank's transaction reference (optional; a stable hash is used without it)
 * Pure: no I/O. Errors name the line so staff can fix the file.
 */
export interface StatementLine {
  lineNo: number;
  lineKey: string;
  bankRef: string | null;
  amount: Money;
  occurredAt: Date;
  description: string;
}

export class StatementFormatError extends Error {
  constructor(
    readonly lineNo: number,
    message: string,
  ) {
    super(`line ${lineNo}: ${message}`);
    this.name = 'StatementFormatError';
  }
}

function splitCsv(text: string): string[][] {
  const rows: string[][] = [];
  let field = '';
  let row: string[] = [];
  let quoted = false;
  for (let i = 0; i < text.length; i++) {
    const ch = text[i]!;
    if (quoted) {
      if (ch === '"' && text[i + 1] === '"') {
        field += '"';
        i++;
      } else if (ch === '"') quoted = false;
      else field += ch;
    } else if (ch === '"') quoted = true;
    else if (ch === ',') {
      row.push(field);
      field = '';
    } else if (ch === '\n' || ch === '\r') {
      if (ch === '\r' && text[i + 1] === '\n') i++;
      row.push(field);
      rows.push(row);
      row = [];
      field = '';
    } else field += ch;
  }
  row.push(field);
  rows.push(row);
  return rows.filter((r) => r.some((f) => f.trim() !== ''));
}

function parseDate(s: string, lineNo: number): Date {
  const v = s.trim();
  const vn = /^(\d{1,2})\/(\d{1,2})\/(\d{4})(?:[ T](\d{1,2}):(\d{2})(?::(\d{2}))?)?$/.exec(v);
  if (vn) {
    const [, d, m, y, hh = '0', mm = '0', ss = '0'] = vn;
    const [day, month, year] = [Number(d), Number(m), Number(y)];
    const calendar = new Date(Date.UTC(year, month - 1, day));
    const realDay = calendar.getUTCFullYear() === year && calendar.getUTCMonth() === month - 1 && calendar.getUTCDate() === day; // rejects 31/02
    if (realDay && Number(hh) < 24 && Number(mm) < 60 && Number(ss) < 60) {
      const date = new Date(`${y}-${m!.padStart(2, '0')}-${d!.padStart(2, '0')}T${hh.padStart(2, '0')}:${mm.padStart(2, '0')}:${ss.padStart(2, '0')}+07:00`);
      if (!Number.isNaN(date.getTime())) return date;
    }
  } else if (/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2}(\.\d+)?)?(Z|[+-]\d{2}:\d{2})$/.test(v)) {
    const date = new Date(v);
    if (!Number.isNaN(date.getTime())) return date;
  }
  throw new StatementFormatError(lineNo, `unreadable date "${v}"`);
}

/** Returns null for debits (outgoing money); throws for anything that is not a whole-đồng amount. */
function parseAmount(s: string, lineNo: number): Money | null {
  const v = s.trim().replace(/\s/g, '');
  const m = /^([+-]?)(\d{1,3}(?:[.,]\d{3})+|\d+)(?:[.,]00)?$/.exec(v);
  if (!m) throw new StatementFormatError(lineNo, `unreadable amount "${s}"`);
  if (m[1] === '-') return null;
  const digits = m[2]!.replace(/[.,]/g, '');
  if (digits.length > 15) throw new StatementFormatError(lineNo, 'amount too large');
  const amount = Money.parse(digits.replace(/^0+(?=\d)/, ''));
  return amount.isPositive() ? amount : null;
}

export function parseGenericCsv(text: string): { lines: StatementLine[]; totalRows: number } {
  const [header, ...rows] = splitCsv(text.replace(/^﻿/, ''));
  const cols = (header ?? []).map((h) => h.trim().toLowerCase());
  const at = (n: string) => cols.indexOf(n);
  for (const required of ['date', 'amount', 'description']) {
    if (at(required) < 0) throw new StatementFormatError(1, `missing column "${required}" (expected: date,amount,description[,reference])`);
  }
  const lines: StatementLine[] = [];
  rows.forEach((r, i) => {
    const lineNo = i + 2;
    const get = (n: string) => (at(n) >= 0 ? (r[at(n)] ?? '').trim() : '');
    const amount = parseAmount(get('amount'), lineNo);
    const occurredAt = parseDate(get('date'), lineNo);
    if (!amount) return; // debit
    const description = get('description').normalize('NFC').slice(0, 500);
    const bankRef = get('reference') || null;
    const lineKey = bankRef
      ? `ref:${bankRef}`
      : `hash:${createHash('sha256').update(`${occurredAt.toISOString()}|${amount.toString()}|${description}`).digest('hex').slice(0, 40)}`;
    lines.push({ lineNo, lineKey, bankRef, amount, occurredAt, description });
  });
  return { lines, totalRows: rows.length };
}
