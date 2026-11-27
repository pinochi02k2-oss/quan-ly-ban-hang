import ExcelJS from 'exceljs';
import { describe, expect, it } from 'vitest';
import { SIMULATED_BANNER, type Cell, type WorkbookSpec } from '../src/modules/exports/application/excel-writer';
import { moneyToCellNumber, safeText, UnsafeMoneyCellError } from '../src/modules/exports/domain/cell-safety';
import { WriteExcelFileWriter } from '../src/modules/exports/infrastructure/write-excel-file.writer';
import { Money } from '../src/shared/domain/money';

/** Files are read back with an independent library (exceljs, test-only) — we check bytes, not our intent. */
const writer = new WriteExcelFileWriter();
const readBack = async (spec: WorkbookSpec) => {
  const wb = new ExcelJS.Workbook();
  // exceljs' typings predate Node's generic Buffer; the bytes are a plain Node Buffer.
  await wb.xlsx.load((await writer.write(spec)) as unknown as ArrayBuffer);
  return wb;
};
const text = (value: string): Cell => ({ kind: 'text', value });
const money = (v: string): Cell => ({ kind: 'money', value: Money.parse(v) });
const columns = [
  { title: 'Mã đơn', width: 14 },
  { title: 'Số điện thoại', width: 14 },
  { title: 'Sản phẩm', width: 24 },
  { title: 'COD', width: 12 },
];

describe('cell safety (EXCEL §5, pure)', () => {
  it('EXP-05 formula injection: = + - @ TAB at the start become text; other text is unchanged', () => {
    for (const s of ['=1+1', '+84 912', '-5', '@SUM(A1)', '\tx', '=HYPERLINK("http://x","y")']) expect(safeText(s)).toBe(`'${s}`);
    expect(safeText('\r=cmd')).toBe('\n=cmd'); // CR becomes LF first; a cell starting with a line break is not a formula
    for (const s of ['A12 Đỏ/M', '0912345678', 'giao giờ hành chính', '1=1']) expect(safeText(s)).toBe(s);
  });

  it('text is NFC, keeps line breaks, drops XML-illegal control characters', () => {
    expect(safeText('Nguyễn')).toBe('Nguyễn');
    expect(safeText('a\r\nb\rc')).toBe('a\nb\nc');
    expect(safeText('x\u0000y\u0007z\u001Fw')).toBe('xyzw');
  });

  it('money cells are exact integers or refused', () => {
    expect(moneyToCellNumber(Money.parse('123456789012345'))).toBe(123456789012345);
    expect(moneyToCellNumber(Money.parse('0'))).toBe(0);
    expect(() => moneyToCellNumber(Money.of(2n ** 53n + 1n))).toThrow(UnsafeMoneyCellError);
  });
});

describe('ExcelWriter on write-excel-file 4.1.1 (ADR-012), verified by reading the file back', () => {
  it('EXP-06 phones and references stay text with their leading zero; money is a #,##0 number; multi-line wraps', async () => {
    const wb = await readBack({
      sheets: [{ name: 'Tất cả đơn', columns, rows: [[text('0012345678'), text('0912345678'), { kind: 'multiline', value: 'A12 Đỏ/M ×2\nB7 ×1' }, money('300000')]] }],
    });
    const row = wb.getWorksheet('Tất cả đơn')!.getRow(2);
    expect(row.getCell(1).value).toBe('0012345678');
    expect(row.getCell(2).value).toBe('0912345678');
    expect(row.getCell(2).type).toBe(ExcelJS.ValueType.String);
    expect(row.getCell(3).value).toBe('A12 Đỏ/M ×2\nB7 ×1');
    expect(row.getCell(3).alignment?.wrapText).toBe(true);
    expect(row.getCell(4).value).toBe(300000);
    expect(row.getCell(4).numFmt).toBe('#,##0');
  });

  it('EXP-05 an injected formula is stored as text, never as a formula cell', async () => {
    const wb = await readBack({ sheets: [{ name: 'S', columns, rows: [[text('=HYPERLINK("http://evil","x")'), text('+84'), text('ok'), money('1')]] }] });
    const c = wb.getWorksheet('S')!.getRow(2).getCell(1);
    expect(c.type).toBe(ExcelJS.ValueType.String);
    expect(c.value).toBe(`'=HYPERLINK("http://evil","x")`);
  });

  it('EXP-11 the simulated banner and the header block come first; the header row is frozen, filtered and the sheet protected', async () => {
    const wb = await readBack({
      simulatedBanner: true,
      sheets: [
        { name: 'Tất cả đơn', headerBlock: ['Shop Demo', 'Phiên bản v2 · hash 3f2a9c01b4aa'], columns, rows: [[text('A'), text('0912345678'), text('x'), money('5')], [text('B'), text('0987654321'), text('y'), money('6')]], freezeHeader: true, autoFilter: true, protect: true },
        { name: 'Thống kê', columns: [{ title: 'Chỉ số', width: 20 }], rows: [[text('Tổng')]] },
      ],
    });
    const ws = wb.getWorksheet('Tất cả đơn')!;
    expect(ws.getRow(1).getCell(1).value).toBe(SIMULATED_BANNER);
    expect(ws.getRow(2).getCell(1).value).toBe('Shop Demo');
    expect(ws.getRow(5).getCell(1).value).toBe('Mã đơn'); // banner, 2 header lines, spacer, then the table header
    expect(ws.views[0]).toMatchObject({ state: 'frozen', ySplit: 5 });
    expect(ws.autoFilter).toBe('A5:D7');
    // exceljs parses <sheetProtection> but its typings do not declare the property.
    expect((ws as unknown as { sheetProtection?: unknown }).sheetProtection).toMatchObject({ sheet: true });
    expect(wb.getWorksheet('Thống kê')!.getRow(1).getCell(1).value).toBe(SIMULATED_BANNER);
    expect(wb.worksheets.map((w) => w.name)).toEqual(['Tất cả đơn', 'Thống kê']);
  });

  it('refuses malformed specs: bad sheet names, ragged rows, empty workbooks', async () => {
    await expect(writer.write({ sheets: [] })).rejects.toThrow(/at least one sheet/);
    await expect(writer.write({ sheets: [{ name: 'a/b', columns, rows: [] }] })).rejects.toThrow(/invalid sheet name/);
    await expect(writer.write({ sheets: [{ name: 'x'.repeat(32), columns, rows: [] }] })).rejects.toThrow(/invalid sheet name/);
    await expect(writer.write({ sheets: [{ name: 'S', columns, rows: [[text('only one')]] }] })).rejects.toThrow(/has 1 cells, expected 4/);
  });

  it('EXP-09 10,000 orders are written well within budget (time and heap)', async () => {
    const rows: Cell[][] = Array.from({ length: 10_000 }, (_, i) => [text(`3F2A${String(i).padStart(6, '0')}`), text('0912345678'), { kind: 'multiline', value: 'A12 Đỏ/M ×2\nB7 ×1' }, money('300000')]);
    const t0 = performance.now();
    const h0 = process.memoryUsage().heapUsed;
    const bytes = await writer.write({ sheets: [{ name: 'Tất cả đơn', columns, rows, freezeHeader: true, autoFilter: true }] });
    const ms = performance.now() - t0;
    const heapMb = (process.memoryUsage().heapUsed - h0) / 1e6;
    expect(ms).toBeLessThan(10_000);
    expect(heapMb).toBeLessThan(300);
    const wb = new ExcelJS.Workbook();
    await wb.xlsx.load(bytes as unknown as ArrayBuffer);
    expect(wb.getWorksheet('Tất cả đơn')!.rowCount).toBe(10_001);
  });
});
