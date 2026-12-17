import { describe, expect, it } from 'vitest';
import { checkEvidence, EVIDENCE_MAX_BYTES, HOLD_DECISIONS, holdResolutionErrorText, isTotpCode } from './hold-resolution';

describe('hold resolution form (11.B)', () => {
  it('HRS-W1 the decisions are the two of the API', () => {
    expect([...HOLD_DECISIONS].sort()).toEqual(['EXTRA_WAYBILL_CANCELLED', 'NO_DUPLICATE']);
  });
  it('HRS-W2 evidence: PNG, JPEG or PDF, not empty, at most 2 MB', () => {
    expect(checkEvidence({ type: 'application/pdf', size: 10 })).toEqual({ ok: true });
    expect(checkEvidence({ type: 'image/png', size: EVIDENCE_MAX_BYTES })).toEqual({ ok: true });
    expect(checkEvidence({ type: 'image/png', size: EVIDENCE_MAX_BYTES + 1 })).toEqual({ ok: false, code: 'EVIDENCE_SIZE' });
    expect(checkEvidence({ type: 'image/gif', size: 10 })).toEqual({ ok: false, code: 'EVIDENCE_TYPE' });
    expect(checkEvidence({ type: 'image/png', size: 0 })).toEqual({ ok: false, code: 'EVIDENCE_EMPTY' });
  });
  it('HRS-W3 the code is exactly six digits', () => {
    expect(isTotpCode('123456')).toBe(true);
    for (const bad of ['12345', '1234567', '12345a', ' 12345', '']) expect(isTotpCode(bad)).toBe(false);
  });
  it('HRS-W4 every refusal the API gives has a message; 429 and unknown codes are handled', () => {
    for (const c of ['STEP_UP_REQUIRED', 'RESOLVER_ROLE_MISSING', 'RESOLVER_NOT_ELIGIBLE', 'SEPARATION_OF_DUTIES', 'OPERATOR_NOT_ALLOWED', 'ROLE_CONFLICT', 'NO_ELIGIBLE_RESOLVER', 'HOLD_NOT_OPEN', 'EVIDENCE_TYPE_MISMATCH']) {
      expect(holdResolutionErrorText(c, 400), c).not.toMatch(/Không thực hiện được/);
    }
    expect(holdResolutionErrorText(undefined, 429)).toContain('thử lại');
    expect(holdResolutionErrorText('NEW_CODE', 500)).toBe('Không thực hiện được (NEW_CODE).');
  });
});
