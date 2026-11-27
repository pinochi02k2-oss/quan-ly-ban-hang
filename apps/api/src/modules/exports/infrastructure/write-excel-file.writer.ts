import { Injectable } from '@nestjs/common';
import writeExcelFile from 'write-excel-file/node';
import { getSelfClosingTagMarkup, insertElementMarkupAccordingToOrderOfSiblings } from 'write-excel-file/utility';
import { ExcelWriter, isValidSheetName, SIMULATED_BANNER, type Cell, type SheetSpec, type WorkbookSpec } from '../application/excel-writer';
import { MONEY_FORMAT, moneyToCellNumber, safeText } from '../domain/cell-safety';

/** Child order of <worksheet> (ECMA-376 Part 1, CT_Worksheet); Excel rejects out-of-order elements. */
const WORKSHEET_ORDER = [
  'sheetPr', 'dimension', 'sheetViews', 'sheetFormatPr', 'cols', 'sheetData', 'sheetCalcPr', 'sheetProtection', 'protectedRanges', 'scenarios',
  'autoFilter', 'sortState', 'dataConsolidate', 'customSheetViews', 'mergeCells', 'phoneticPr', 'conditionalFormatting', 'dataValidations',
  'hyperlinks', 'printOptions', 'pageMargins', 'pageSetup', 'headerFooter', 'rowBreaks', 'colBreaks', 'customProperties', 'cellWatches',
  'ignoredErrors', 'smartTags', 'drawing', 'legacyDrawing', 'legacyDrawingHF', 'picture', 'oleObjects', 'controls', 'webPublishItems', 'tableParts', 'extLst',
];

type LibCell = { type?: typeof String | typeof Number; value?: string | number; format?: string; wrap?: boolean; fontWeight?: 'bold' } | null;

function columnLetter(n: number): string {
  let s = '';
  for (let i = n; i > 0; i = Math.floor((i - 1) / 26)) s = String.fromCharCode(65 + ((i - 1) % 26)) + s;
  return s;
}

function toLibCell(c: Cell): LibCell {
  switch (c.kind) {
    case 'text':
      return { type: String, value: safeText(c.value) };
    case 'multiline':
      return { type: String, value: safeText(c.value), wrap: true };
    case 'money':
      return { type: Number, value: moneyToCellNumber(c.value), format: MONEY_FORMAT };
    case 'integer':
      if (!Number.isSafeInteger(c.value)) throw new Error(`integer cell ${c.value} is not a safe integer`);
      return { type: Number, value: c.value };
    case 'empty':
      return null;
  }
}

/**
 * ExcelWriter on write-excel-file 4.1.1 (ADR-012). Autofilter and sheet protection, which the library
 * does not offer, are added by a small "feature" that inserts the elements in schema order.
 */
@Injectable()
export class WriteExcelFileWriter extends ExcelWriter {
  async write(spec: WorkbookSpec): Promise<Buffer> {
    if (spec.sheets.length === 0) throw new Error('a workbook needs at least one sheet');
    const layouts = spec.sheets.map((s) => this.layout(s, spec.simulatedBanner === true));
    const feature = {
      files: {
        transform: {
          'xl/worksheets/sheet{id}.xml': {
            transform: (xml: string, _options: unknown, props: { sheetIndex: number }) => {
              const l = layouts[props.sheetIndex];
              if (!l) return xml;
              let out = xml;
              if (l.autoFilterRef) out = insertElementMarkupAccordingToOrderOfSiblings(out, getSelfClosingTagMarkup('autoFilter', { ref: l.autoFilterRef }), WORKSHEET_ORDER, 'worksheet');
              if (l.protect)
                out = insertElementMarkupAccordingToOrderOfSiblings(
                  out,
                  getSelfClosingTagMarkup('sheetProtection', { sheet: '1', objects: '1', scenarios: '1', autoFilter: '0', sort: '0' }),
                  WORKSHEET_ORDER,
                  'worksheet',
                );
              return out;
            },
          },
        },
      },
    };
    const sheets = layouts.map((l, i) => ({
      data: l.data,
      sheet: spec.sheets[i]!.name,
      columns: spec.sheets[i]!.columns.map((c) => ({ width: c.width })),
      ...(l.stickyRows > 0 ? { stickyRowsCount: l.stickyRows } : {}),
    }));
    return writeExcelFile(sheets, { features: [feature] }).toBuffer();
  }

  private layout(s: SheetSpec, banner: boolean) {
    if (!isValidSheetName(s.name)) throw new Error(`invalid sheet name ${JSON.stringify(s.name)}`);
    const width = s.columns.length;
    for (const [i, r] of s.rows.entries()) if (r.length !== width) throw new Error(`sheet ${s.name} row ${i + 1} has ${r.length} cells, expected ${width}`);
    const top = [...(banner ? [SIMULATED_BANNER] : []), ...(s.headerBlock ?? [])].map((line): LibCell[] => [{ type: String, value: safeText(line), fontWeight: 'bold' }, ...Array<LibCell>(width - 1).fill(null)]);
    const spacer: LibCell[][] = top.length > 0 ? [Array<LibCell>(width).fill(null)] : [];
    const header: LibCell[] = s.columns.map((c) => ({ type: String, value: safeText(c.title), fontWeight: 'bold', wrap: true }));
    const data: LibCell[][] = [...top, ...spacer, header, ...s.rows.map((r) => r.map(toLibCell))];
    const headerRow = top.length + spacer.length + 1; // 1-based
    const lastRow = headerRow + s.rows.length;
    return {
      data,
      stickyRows: s.freezeHeader ? headerRow : 0,
      autoFilterRef: s.autoFilter ? `A${headerRow}:${columnLetter(width)}${Math.max(lastRow, headerRow)}` : null,
      protect: s.protect === true,
    };
  }
}
