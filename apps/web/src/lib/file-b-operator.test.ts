import { NextRequest } from 'next/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';

const api = vi.hoisted(() => vi.fn());
vi.mock('server-only', () => ({}));
vi.mock('./session', () => ({ api, API_URL: '', COOKIE: {}, cookieOptions: () => ({}) }));

import { POST } from '../app/bff/carrier-results-import/route';
import { mayImportResults } from './file-b';

const SHOP = '11111111-1111-4111-8111-111111111111';
const VERSION = '22222222-2222-4222-8222-222222222222';
const KEY = '33333333-3333-4333-8333-333333333333';

describe('the import of a result file and the operations centre (OPR-05, O-36, O-39)', () => {
  beforeEach(() => api.mockReset());

  it('the form is for members of the shop who may dispatch, never for somebody who is assigned to it as an operator', () => {
    const dispatch = ['shipments.dispatch'];
    expect(mayImportResults(dispatch, SHOP, [])).toBe(true);
    expect(mayImportResults([], SHOP, [])).toBe(false);
    expect(mayImportResults(dispatch, SHOP, [{ tenantId: SHOP }])).toBe(false); // also when the same person is a member (O-39)
    expect(mayImportResults(dispatch, SHOP, [{ tenantId: VERSION }])).toBe(true); // an operator of another shop, at work in their own
  });

  it('a request sent by hand gets the refusal of the API as it is: the route decides nothing and hides nothing', async () => {
    api.mockResolvedValue({ status: 403, body: { code: 'OPERATOR_NOT_ALLOWED' } });
    const body = { versionId: VERSION, carrierCode: 'GHN', filename: 'kq.csv', csv: 'Ma don hang,Ma van don\nABCDEF1234,GHN1', idempotencyKey: KEY };
    const res = await POST(new NextRequest('https://shop.example.com/bff/carrier-results-import', { method: 'POST', headers: { origin: 'https://shop.example.com', host: 'shop.example.com' }, body: JSON.stringify(body) }));
    expect([res.status, await res.json()]).toEqual([403, { code: 'OPERATOR_NOT_ALLOWED' }]);
    expect(api).toHaveBeenCalledTimes(1); // through the session of the caller, and nothing else
    expect(api).toHaveBeenCalledWith(`/api/v1/export-versions/${VERSION}/carrier-results/import`, { method: 'POST', body: { carrierCode: 'GHN', filename: 'kq.csv', csv: body.csv }, headers: { 'Idempotency-Key': KEY } });
  });
});
