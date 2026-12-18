import { describe, expect, it } from 'vitest';
import { HOLD_EVENT_LABEL, holdEvidenceHref, holdSummary, isUuid, ORDER_STATUS_LABEL, shortId } from './holds';

describe('order and hold labels (11.B)', () => {
  it('HLD-W1 a hold is summarised by its state and case number; an unknown state is shown as it is', () => {
    expect(holdSummary('OPEN', 2)).toBe('Đang giữ đơn · ca 2');
    expect(holdSummary('RESOLVED', 1)).toBe('Đã giải quyết · ca 1');
    expect(holdSummary('NEW_STATE', 3)).toBe('NEW_STATE · ca 3');
  });
  it('HLD-W2 every event kind of the API has a Vietnamese label, and every order status too', () => {
    expect(Object.keys(HOLD_EVENT_LABEL).sort()).toEqual(['EVIDENCE_ADDED', 'OPENED', 'REOPENED', 'RESOLVED']);
    expect(Object.keys(ORDER_STATUS_LABEL).sort()).toEqual(['CANCELLED', 'CONFIRMED', 'DRAFT']);
  });
  it('HLD-W3 an id is shortened to its first eight characters', () => {
    expect(shortId('4bfd7354-77fb-4e9c-9ed0-8b628aaa2eed')).toBe('4bfd7354');
  });
  it('HLD-W4 the evidence link carries the order and the event as query parameters; only UUIDs pass the check', () => {
    const o = '11111111-1111-4111-8111-111111111111';
    const e = '22222222-2222-4222-8222-222222222222';
    expect(holdEvidenceHref(o, e)).toBe(`/bff/hold-evidence?order=${o}&event=${e}`);
    expect([isUuid(o), isUuid('x'), isUuid(null), isUuid(`${o}/..`)]).toEqual([true, false, false, false]);
  });
});
