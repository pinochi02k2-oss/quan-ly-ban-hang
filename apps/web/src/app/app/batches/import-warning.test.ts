import { renderToStaticMarkup } from 'react-dom/server';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import type { Me } from '../../../lib/session';
import { ImportWarning } from './import-warning';

const { answer, asked } = vi.hoisted(() => ({ answer: { status: 200, body: {} as unknown }, asked: [] as string[] }));
vi.mock('server-only', () => ({}));
vi.mock('../../../lib/session', () => ({ api: (path: string) => (asked.push(path), Promise.resolve(answer)) }));

const me = (...permissions: string[]) => ({ permissions }) as Me;
const warning = { waiting: 3, versions: [{ batchId: 'b1', versionId: 'v1', versionNo: 2, waiting: 2, startedAt: '2027-01-01T03:00:00.000Z' }, { batchId: 'b2', versionId: 'v2', versionNo: 1, waiting: 1, startedAt: '2027-01-02T03:00:00.000Z' }], versionCount: 2, oldestStart: '2027-01-01T03:00:00.000Z', blockedUntil: '2027-01-31T03:00:00.000Z' as string | null };
const shown = async (p: { me: Me; batchId?: string }) => renderToStaticMarkup(await ImportWarning(p));

beforeEach(() => {
  asked.length = 0;
  Object.assign(answer, { status: 200, body: { warning } });
});

describe('ONE-72 the warning about rows of a File B that wait', () => {
  it('says how many wait, since when, in which versions, until when it is blocked and how to lift that', async () => {
    const html = await shown({ me: me('shipments.read') });
    expect(html).toMatch(/Chưa nhập được.*<strong>3<\/strong> đơn.*thu hồi quyền gửi hàng.*href="\/app\/batches\/b1">.*v2: 2 đơn.*href="\/app\/batches\/b2">.*v1: 1 đơn/);
    Object.assign(answer, { body: { warning: { ...warning, blockedUntil: null, versionCount: 25 } } });
    expect(await shown({ me: me('shipments.read') })).toMatch(/Đã nhập được.*không còn hiệu lực.*Còn 23 phiên bản nữa/);
  });

  it('on the page of a batch only when its rows are among them', async () => {
    expect(await shown({ me: me('shipments.read'), batchId: 'b2' })).toMatch(/Lô này, phiên bản v1/);
    expect(await shown({ me: me('shipments.read'), batchId: 'b3' })).toBe('');
  });

  it('nothing without a warning, for whoever the API refuses, and the API is not asked for whoever may not see parcels', async () => {
    Object.assign(answer, { body: { warning: null } });
    expect(await shown({ me: me('shipments.read') })).toBe('');
    Object.assign(answer, { status: 403, body: { code: 'FORBIDDEN' } });
    expect(await shown({ me: me('shipments.read') })).toBe('');
    asked.length = 0;
    expect(await shown({ me: me('orders.read') })).toBe('');
    expect(asked).toEqual([]);
  });
});
