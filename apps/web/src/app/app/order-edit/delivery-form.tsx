'use client';

import { deliveryOf, deliveryPatch, EDIT_PROBLEM_TEXT, editErrorText, type Delivery, type EditedOrder } from '../../../lib/order-edit';
import { useWrite, WriteNote } from '../change-requests/use-write';
import { useTyped } from '../orders/use-typed';

/** Shipping fee, discount and note of an order. Only what differs is sent. */
export function DeliveryForm({ order }: { order: EditedOrder }) {
  const { busy, note, send } = useWrite('edit-order', order.id, editErrorText);
  const { text, type } = useTyped(deliveryOf(order));
  const patch = deliveryPatch(order, text);
  const field = (key: keyof Delivery) => ({ id: `delivery-${key}`, value: text[key], onChange: (e: { target: { value: string } }) => type(key, e.target.value) });
  return (
    <form
      className="card"
      data-testid="delivery"
      aria-label="Phí giao, giảm giá và ghi chú"
      onSubmit={(e) => {
        e.preventDefault();
        if ('body' in patch) void send(patch.body, { version: order.version, done: 'Đã lưu.' });
      }}
    >
      <h2>Phí giao, giảm giá và ghi chú</h2>
      <div className="beside">
        <div>
          <label htmlFor="delivery-shippingFee">Phí giao (đồng)</label>
          <input inputMode="numeric" {...field('shippingFee')} />
        </div>
        <div>
          <label htmlFor="delivery-orderDiscount">Giảm cả đơn (đồng)</label>
          <input inputMode="numeric" {...field('orderDiscount')} />
        </div>
      </div>
      <p className="muted">Phí giao chỉ cộng vào tiền thu khi giao (COD) nếu chính sách của shop đặt như vậy.</p>
      <label htmlFor="delivery-notes">Ghi chú cho shipper (in trên đơn giao)</label>
      <textarea rows={3} maxLength={2000} {...field('notes')} />
      {'problem' in patch && EDIT_PROBLEM_TEXT[patch.problem] && <p className="error">{EDIT_PROBLEM_TEXT[patch.problem]}</p>}
      <button type="submit" className="secondary" disabled={busy || 'problem' in patch}>
        Lưu phí, giảm giá, ghi chú
      </button>
      <WriteNote note={note} />
    </form>
  );
}
