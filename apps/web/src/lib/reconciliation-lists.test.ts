import { describe, expect, it } from 'vitest';
import { AWAITING_STATUSES, awaitingListQuery, firstPageHref, holdListQuery, nextPageHref } from './reconciliation-lists';

describe('reconciliation work lists (web)', () => {
  it('RQL-W1 the hold list asks for OPEN by default and for RESOLVED only when chosen; an unknown state or a bad cursor is not sent', () => {
    expect(holdListQuery({}).toString()).toBe('state=OPEN');
    expect(holdListQuery({ state: 'RESOLVED', cursor: 'abc_-9' }).toString()).toBe('state=RESOLVED&cursor=abc_-9');
    expect(holdListQuery({ state: 'CLEAR', cursor: "';--" }).toString()).toBe('state=OPEN');
    expect(holdListQuery({ state: ['OPEN', 'RESOLVED'], cursor: 'x'.repeat(121) }).toString()).toBe('state=OPEN');
  });
  it('RQL-W2 the carrier list sends only the filters the API accepts', () => {
    expect([...AWAITING_STATUSES].sort()).toEqual(['MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING', 'UNKNOWN_NEEDS_RECONCILIATION']);
    expect(awaitingListQuery({ status: 'MANUAL_RECONCILIATION', carrierCode: 'GHN', hasOpenRequest: 'true', awaitingIndependentResolver: 'false', cursor: 'c1' }).toString()).toBe(
      'status=MANUAL_RECONCILIATION&carrierCode=GHN&hasOpenRequest=true&awaitingIndependentResolver=false&cursor=c1',
    );
    expect(awaitingListQuery({ status: 'SUCCEEDED', carrierCode: 'VNPOST', hasOpenRequest: 'yes', awaitingIndependentResolver: '1', other: 'x' }).toString()).toBe('');
  });
  it('RQL-W3 the next page keeps the filters and replaces the cursor; the last page has no link; the first page drops the cursor', () => {
    const q = awaitingListQuery({ status: 'MANUAL_RECONCILIATION', cursor: 'old' });
    expect(nextPageHref('/app/carrier-reconciliation', q, 'new')).toBe('/app/carrier-reconciliation?status=MANUAL_RECONCILIATION&cursor=new');
    expect(nextPageHref('/app/carrier-reconciliation', q, null)).toBeNull();
    expect(firstPageHref('/app/carrier-reconciliation', q)).toBe('/app/carrier-reconciliation?status=MANUAL_RECONCILIATION');
    expect(firstPageHref('/app/carrier-reconciliation', new URLSearchParams())).toBe('/app/carrier-reconciliation');
    expect(q.get('cursor')).toBe('old'); // not changed in place
  });
});
