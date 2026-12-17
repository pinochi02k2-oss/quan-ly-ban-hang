import { describe, expect, it } from 'vitest';
import { CARRIER_CODE, checkCsv, CSV_MAX_CHARS, FILE_B_ERROR_TEXT, fileBErrorText, safeOrderRef } from './file-b';

describe('File B screens (11.B)', () => {
  it('FBW-W1 the carrier code is upper case letters, digits and underscore, 2 to 20 characters', () => {
    for (const ok of ['GHN', 'VTP', 'J_T_EXPRESS', 'A1']) expect(CARRIER_CODE.test(ok), ok).toBe(true);
    for (const bad of ['', 'G', 'ghn', 'GHN ', 'A'.repeat(21), 'GHN-1']) expect(CARRIER_CODE.test(bad), bad).toBe(false);
  });
  it('FBW-W2 the result file is non-empty text of at most 2,000,000 characters', () => {
    expect(checkCsv('Ma don hang,Ma van don\nABC,VTP1')).toEqual({ ok: true });
    expect(checkCsv('x'.repeat(CSV_MAX_CHARS))).toEqual({ ok: true });
    expect(checkCsv('x'.repeat(CSV_MAX_CHARS + 1))).toEqual({ ok: false, code: 'CSV_TOO_LARGE' });
    expect(checkCsv('  \n ')).toEqual({ ok: false, code: 'CSV_EMPTY' });
    expect(checkCsv('ạ'.repeat(900_000))).toEqual({ ok: false, code: 'CSV_TOO_LARGE' }); // under the character cap, over the byte cap
    expect(checkCsv('a\u0000b')).toEqual({ ok: false, code: 'CSV_NOT_TEXT' });
  });
  it('FBW-W4 only a plausible order reference is shown for a row that needs review', () => {
    expect(safeOrderRef('ABCDEF1234')).toBe('ABCDEF1234');
    expect(safeOrderRef('Nguyen Van A, 12 Le Loi')).toBe('(giá trị không hợp lệ)');
    expect(safeOrderRef('')).toBe('(giá trị không hợp lệ)');
  });
  it('FBW-W3 every refusal of the start and the import has a message, and an unknown one shows its code', () => {
    for (const c of ['FILE_B_START_NOT_ENABLED', 'FILE_B_NOT_ELIGIBLE', 'SEPARATION_OF_DUTIES', 'OPERATOR_NOT_ALLOWED', 'IDENTITY_UNVERIFIED', 'ROLE_CONFLICT', 'NO_ELIGIBLE_SUBMITTER', 'STALE_VERSION', 'ORDER_ALREADY_SUBMITTED', 'VERSION_NOT_CURRENT', 'NOT_APPROVED', 'APPROVAL_INVALIDATED', 'VERSION_CHANNEL_API', 'VERSION_CHANNEL_NOT_FILE_B', 'VERSION_NOT_DISPATCHABLE', 'VERSION_NOT_IMPORTABLE', 'SHIPPING_ACCOUNT_UNAVAILABLE', 'SIMULATED_DATA_TO_REAL_CARRIER', 'CARRIER_CODE_MISMATCH', 'FILE_ALREADY_IMPORTED', 'MISSING_COLUMNS', 'EMPTY_FILE', 'STEP_UP_REQUIRED']) {
      expect(fileBErrorText(c, 409), c).not.toMatch(/Không thực hiện được/);
    }
    for (const [c, t] of Object.entries(FILE_B_ERROR_TEXT)) if (c !== 'ORDER_HOLD_OPEN') expect(t, c).not.toMatch(/hold/i);
    for (const c of ['FORBIDDEN', 'NOT_FOUND', 'ORDER_HOLD_OPEN']) expect(fileBErrorText(c, 403), c).not.toMatch(/Không thực hiện được/);
    expect(fileBErrorText('NEW', 500)).toBe('Không thực hiện được (NEW).');
  });
});
