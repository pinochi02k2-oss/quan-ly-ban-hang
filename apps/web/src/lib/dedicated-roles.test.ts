import { describe, expect, it } from 'vitest';
import { DEDICATED_ROLE_CODES, DEDICATED_ROLE_ERROR_TEXT, DEDICATED_ROLE_HINT, dedicatedErrorText, heldDedicated, isDedicatedRole } from './dedicated-roles';

describe('dedicated roles on the members screen (11.B)', () => {
  it('ROLE-W1 the four codes of the API are the four the screen offers, each with what it is for; an ordinary role is not one of them', () => {
    expect([...DEDICATED_ROLE_CODES].sort()).toEqual(['carrier_file_submitter', 'carrier_outcome_resolver', 'carrier_reconciliation_resolver', 'order_change_approver', 'order_confirmer']);
    expect(Object.keys(DEDICATED_ROLE_HINT)).toEqual(DEDICATED_ROLE_CODES);
    for (const [code, hint] of Object.entries(DEDICATED_ROLE_HINT)) expect(hint, code).toMatch(/^Được .+ Cấp cho .+\.$/);
    expect(isDedicatedRole('carrier_file_submitter')).toBe(true);
    expect(isDedicatedRole('shop_manager')).toBe(false);
    expect(isDedicatedRole('toString')).toBe(false); // not found through the prototype
  });
  it('ROLE-W2 the dedicated roles a member holds are picked out of its role codes', () => {
    expect(heldDedicated(['shop_manager', 'carrier_outcome_resolver'])).toEqual(['carrier_outcome_resolver']);
    expect(heldDedicated(['order_staff'])).toEqual([]);
  });
  it('ROLE-W3 every refusal the API gives for a grant or a revocation has a message, and an unknown code shows itself', () => {
    for (const code of ['GRANTOR_NOT_OWNER', 'SELF_GRANT_NOT_ALLOWED', 'RECIPIENT_NOT_ELIGIBLE', 'ROLE_CONFLICT', 'MEMBER_NOT_ACTIVE', 'NOT_A_DEDICATED_ROLE', 'OPERATOR_NOT_ALLOWED', 'CONTACT_DATA_IN_NOTE']) {
      expect(DEDICATED_ROLE_ERROR_TEXT[code], code).toBeTruthy();
    }
    expect(dedicatedErrorText('ROLE_CONFLICT', 409)).toContain('cùng nhóm');
    expect(dedicatedErrorText('SOMETHING_NEW', 500)).toBe('Không thực hiện được (SOMETHING_NEW).');
    expect(dedicatedErrorText(undefined, 502)).toBe('Không thực hiện được (502).');
  });
});
