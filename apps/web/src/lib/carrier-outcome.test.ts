import { describe, expect, it } from 'vitest';
import { carrierOutcomeErrorText, isCodAmount, isManualResult, outcomeInputError } from './carrier-outcome';

describe('carrier outcome resolution form (11.B)', () => {
  it('COR-W1 only the two manual statuses are worked on', () => {
    expect(isManualResult('MANUAL_RECONCILIATION')).toBe(true);
    expect(isManualResult('MANUAL_SUBMITTING')).toBe(true);
    for (const s of ['SUCCEEDED', 'FAILED_FINAL', 'UNKNOWN_NEEDS_RECONCILIATION', '']) expect(isManualResult(s)).toBe(false);
  });
  it('COR-W2 COD is a whole number of đồng as a string (no float, no sign, no leading zero)', () => {
    for (const ok of ['0', '300000', '9999999999999999999']) expect(isCodAmount(ok), ok).toBe(true);
    for (const bad of ['', '-1', '01', '1.5', '1e3', '12345678901234567890', ' 5']) expect(isCodAmount(bad), bad).toBe(false);
  });
  it('COR-W3 FOUND needs waybill and COD; CONFIRMED_ABSENT has neither', () => {
    expect(outcomeInputError({ outcome: 'FOUND', waybill: 'GHN1', codAccepted: '300000' })).toBeNull();
    expect(outcomeInputError({ outcome: 'FOUND', waybill: '', codAccepted: '300000' })).toBe('FOUND_NEEDS_WAYBILL_AND_COD');
    expect(outcomeInputError({ outcome: 'FOUND', waybill: 'GHN1', codAccepted: '3.5' })).toBe('FOUND_NEEDS_WAYBILL_AND_COD');
    expect(outcomeInputError({ outcome: 'CONFIRMED_ABSENT', waybill: '', codAccepted: '' })).toBeNull();
    expect(outcomeInputError({ outcome: 'CONFIRMED_ABSENT', waybill: 'GHN1', codAccepted: '' })).toBe('ABSENT_HAS_NO_WAYBILL');
    expect(outcomeInputError({ outcome: 'OTHER', waybill: '', codAccepted: '' })).toBe('VALIDATION_FAILED');
  });
  it('COR-W4 every refusal of the API for the request and the resolution has a message', () => {
    for (const c of ['RESULT_NOT_RESOLVABLE', 'REQUEST_ALREADY_OPEN', 'REQUEST_NOT_OPEN', 'ABSENCE_EVIDENCE_INSUFFICIENT', 'WAYBILL_IN_USE', 'FOUND_NEEDS_WAYBILL_AND_COD', 'ABSENT_HAS_NO_WAYBILL', 'STEP_UP_REQUIRED', 'RESOLVER_ROLE_MISSING', 'SEPARATION_OF_DUTIES', 'ROLE_CONFLICT', 'NO_ELIGIBLE_RESOLVER', 'OPERATOR_NOT_ALLOWED', 'CONTACT_DATA_IN_NOTE']) {
      expect(carrierOutcomeErrorText(c, 409), c).not.toMatch(/Không thực hiện được/);
    }
    // The shared texts talk about holds; here they must not.
    for (const c of ['RESOLVER_ROLE_MISSING', 'RESOLVER_NOT_ELIGIBLE', 'SEPARATION_OF_DUTIES', 'OPERATOR_NOT_ALLOWED', 'ROLE_CONFLICT', 'NO_ELIGIBLE_RESOLVER', 'VALIDATION_FAILED', 'NETWORK', 'IDEMPOTENCY_CONFLICT']) {
      expect(carrierOutcomeErrorText(c, 403), c).not.toMatch(/hold/i);
    }
    expect(carrierOutcomeErrorText('NEW', 500)).toBe('Không thực hiện được (NEW).');
  });
});
