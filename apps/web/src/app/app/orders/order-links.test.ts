import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { describe, expect, it } from 'vitest';
import { OrderLinks, type OtherOrders } from './order-links';

const at = '2026-12-31T03:00:00.000Z';
const page = (p: OtherOrders) => renderToStaticMarkup(createElement(OrderLinks, p));

describe('CHG-W18 the page of an order names the other orders of the buyer in the livestream (T-11)', () => {
  it('a later order: which one it is, why it was opened, and the way to the first one', () => {
    const html = page({ follows: { orderId: 'the-first', no: 2, reason: 'Khách nhắn thêm <b>1 áo</b>', at }, followedBy: [] });
    expect(html).toContain('đơn thứ 2 của khách');
    expect(html).toContain('href="/app/orders/the-first"');
    expect(html, 'the words of a person are text, never markup').toContain('Lý do: Khách nhắn thêm &lt;b&gt;1 áo&lt;/b&gt;');
  });

  it('a later order whose reason is not there', () => {
    expect(page({ follows: { orderId: 'the-first', no: 3, reason: null, at }, followedBy: [] })).not.toContain('Lý do');
  });

  it('the first order: every later one with its state', () => {
    const html = page({ follows: null, followedBy: [{ orderId: 'b', no: 2, status: 'DRAFT', at }, { orderId: 'c', no: 3, status: 'CANCELLED', at }] });
    expect(html).toMatch(/href="\/app\/orders\/b">Đơn thứ 2<\/a> <span class="badge">Nháp<.*href="\/app\/orders\/c">Đơn thứ 3<\/a> <span class="badge">Đã huỷ</);
  });

  it('the only order of the buyer: nothing', () => {
    expect(page({ follows: null, followedBy: [] })).toBe('');
  });
});
