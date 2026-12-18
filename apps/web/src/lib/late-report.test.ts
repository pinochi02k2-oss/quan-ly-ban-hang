import { describe, expect, it } from 'vitest';
import { lateReportError, lateReportErrorText, lateReportSummary } from './late-report';

describe('report a late waybill (11.B)', () => {
  it('LAT-W1 carrier, waybill and reason are needed, trimmed, within the API limits', () => {
    expect(lateReportError({ carrierCode: 'GHN', waybill: 'GHN-1', reason: 'khách báo' })).toBeNull();
    expect(lateReportError({ carrierCode: ' ', waybill: 'GHN-1', reason: 'x' })).toBe('VALIDATION_FAILED');
    expect(lateReportError({ carrierCode: 'GHN', waybill: 'W'.repeat(61), reason: 'x' })).toBe('VALIDATION_FAILED');
    expect(lateReportError({ carrierCode: 'C'.repeat(31), waybill: 'W', reason: 'x' })).toBe('VALIDATION_FAILED');
    expect(lateReportError({ carrierCode: 'GHN', waybill: 'W', reason: 'r'.repeat(501) })).toBe('VALIDATION_FAILED');
    expect(lateReportError({ carrierCode: 'GHN', waybill: 'W', reason: 'r'.repeat(500) })).toBeNull();
  });
  it('LAT-W2 the summary says what happened, the case, the duplicate risk and that the reporter cannot resolve', () => {
    const clear = lateReportSummary({ holdId: 'h', caseNo: 2, event: 'OPENED', inFlight: [] });
    expect(clear).toContain('Đã mở hold');
    expect(clear).toContain('ca 2');
    expect(clear).toContain('không được tự giải quyết');
    expect(clear).toContain('bổ sung thông tin');
    expect(clear).not.toContain('chưa chốt');
    const risky = lateReportSummary({ holdId: 'h', caseNo: 1, event: 'EVIDENCE_ADDED', inFlight: [{ resultId: 'r', status: 'REQUESTING', waybill: null, carrierCode: 'GHN' }] });
    expect(risky).toContain('bổ sung');
    expect(risky).toContain('1 dòng gửi hãng chưa chốt');
  });
  it('LAT-W3 refusals have messages, an unknown code shows itself', () => {
    for (const c of ['FORBIDDEN', 'NOT_FOUND', 'VALIDATION_FAILED', 'IDEMPOTENCY_CONFLICT', 'NETWORK']) expect(lateReportErrorText(c, 403), c).not.toMatch(/Không thực hiện được/);
    expect(lateReportErrorText('NEW', 500)).toBe('Không thực hiện được (NEW).');
    expect(lateReportErrorText(undefined, 429)).toContain('thử lại');
  });
});
