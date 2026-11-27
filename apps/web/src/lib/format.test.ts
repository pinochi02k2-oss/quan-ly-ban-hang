import { describe, expect, it } from 'vitest';
import { fillPath, formatVnd, label, PAYMENT_STATUS_LABEL } from './format';

describe('display formatting', () => {
  it('FMT-01 money strings are grouped as text, never converted to a number', () => {
    expect(formatVnd('0')).toBe('0 ₫');
    expect(formatVnd('300000')).toBe('300.000 ₫');
    expect(formatVnd('123456789012345678')).toBe('123.456.789.012.345.678 ₫'); // beyond 2^53, exact
    expect(formatVnd('-5000')).toBe('-5.000 ₫');
    expect(formatVnd('abc')).toBe('abc');
  });

  it('FMT-02 labels fall back to the code; path parameters are filled and checked', () => {
    expect(label(PAYMENT_STATUS_LABEL, 'FULLY_PAID')).toBe('Đã thanh toán đủ');
    expect(label(PAYMENT_STATUS_LABEL, 'NEW_CODE')).toBe('NEW_CODE');
    expect(fillPath('/api/v1/export-versions/{id}/approval', { id: 'a1b2' })).toBe('/api/v1/export-versions/a1b2/approval');
    expect(() => fillPath('/api/v1/export-versions/{id}', { id: '../x' })).toThrow();
  });
});
