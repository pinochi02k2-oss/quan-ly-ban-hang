'use client';

import { useRouter } from 'next/navigation';
import { useState, type ReactNode } from 'react';
import { activeItems, changeBody, draftOf, FORM_PROBLEM_TEXT, offerOf, shownParts, type ChangeDraft } from '../../../../../lib/change-form';
import { formatVnd } from '../../../../../lib/format';
import { PART_LABEL, type OrderContent, type OrderOptions, type Part } from '../../../../../lib/order-changes';
import type { Place } from '../../../../../lib/places';
import { useWrite, WriteNote } from '../../../change-requests/use-write';
import { Why } from '../why';
import { NewAddress, type AddressChoice } from './new-address';

interface Props {
  orderId: string;
  order: OrderContent;
  parts: OrderOptions['change']['parts'];
  /** False when LSC hears nothing from the carrier about the parcel. */
  tracked: boolean;
  addressNow: string | null;
  /** Null when the reader may not see the addresses of the buyer. */
  otherAddresses: AddressChoice[] | null;
  provinces: Place[];
}

/** What somebody wants to be different. It opens as the order is, and only what differs from it is asked for. */
export function ChangeForm({ orderId, order, parts, tracked, addressNow, otherAddresses, provinces }: Props) {
  const router = useRouter();
  const { busy, note, send } = useWrite('ask-change', orderId);
  const [draft, setDraft] = useState(() => draftOf(order));
  const set = (change: Partial<ChangeDraft>) => setDraft((d) => ({ ...d, ...change }));
  const setLine = (id: string, change: Partial<ChangeDraft['lines'][string]>) => setDraft((d) => ({ ...d, lines: { ...d.lines, [id]: { ...d.lines[id]!, ...change } } }));
  // A new address can be chosen at once; the page knows it only after its refresh.
  const [added, setAdded] = useState<AddressChoice[]>([]);
  const addresses = otherAddresses && [...otherAddresses, ...added.filter((a) => !otherAddresses.some((o) => o.id === a.id))];
  const offer = offerOf(parts, addresses && addresses.map((a) => a.id));
  const { back, open } = shownParts(draft, offer);
  const asked = changeBody(order, draft, offer);
  const lessGoods = !tracked && 'parts' in asked && asked.parts.includes('GOODS') && open.includes('GOODS');
  const items = activeItems(order);

  /** A part with its fields, or why it cannot be changed now. */
  const section = (part: Part, fields: ReactNode) => {
    const { obstacle, undoOf } = parts.find((p) => p.part === part)!;
    return (
      <fieldset key={part} data-testid={`part-${part}`}>
        <legend>{PART_LABEL[part]}</legend>
        {undoOf && (
          <label className="check">
            <input type="checkbox" checked={back.includes(part)} onChange={(e) => set({ undo: e.target.checked ? [...back, part] : back.filter((p) => p !== part) })} />
            <span>
              Hãng không làm theo lần đổi trước: trả lại như kiện hàng đang có (<a href={`/app/change-requests/${undoOf}`}>xem lần đổi đó</a>)
            </span>
          </label>
        )}
        {obstacle ? (
          <p className="muted">
            <Why obstacle={obstacle} />
          </p>
        ) : (
          !back.includes(part) && fields
        )}
      </fieldset>
    );
  };

  const form = (
    <form
      className="card"
      data-testid="change-form"
      aria-label="Yêu cầu đổi đơn"
      onSubmit={(e) => {
        e.preventDefault();
        if ('problem' in asked) return;
        void send({ ...asked.body }, { done: 'Đã tạo yêu cầu.' }).then((made) => made?.id && router.push(`/app/change-requests/${made.id}`));
      }}
    >
      {section(
        'ADDRESS',
        addresses === null ? (
          <p className="muted">Cần quyền xem thông tin khách hàng để đổi địa chỉ.</p>
        ) : (
          <>
            <label htmlFor="change-address">Giao tới</label>
            <select id="change-address" value={offer.addressIds.includes(draft.addressId) ? draft.addressId : ''} onChange={(e) => set({ addressId: e.target.value })}>
              <option value="">Giữ nguyên: {addressNow ?? 'chưa có địa chỉ'}</option>
              {addresses.map((a) => (
                <option key={a.id} value={a.id}>
                  {a.text}
                </option>
              ))}
            </select>
            {!draft.adding && (
              <button type="button" className="secondary" onClick={() => set({ adding: true })}>
                Thêm địa chỉ mới của khách
              </button>
            )}
          </>
        ),
      )}
      {section(
        'NOTES',
        <>
          <label htmlFor="change-notes">Ghi chú giao hàng (để trống là bỏ ghi chú)</label>
          <textarea id="change-notes" rows={3} maxLength={2000} value={draft.notes} onChange={(e) => set({ notes: e.target.value })} />
        </>,
      )}
      {section(
        'GOODS',
        <>
          <p className="muted">Chỉ bớt được hàng, không thêm được.</p>
          {items.map((i) => {
            const line = draft.lines[i.id]!;
            return (
              <div key={i.id} className="line" data-testid={`line-${i.sku}`}>
                <label htmlFor={`quantity-${i.id}`}>
                  {i.productName} ({i.sku}) · {formatVnd(i.unitPrice)} · đang có {i.quantity}
                </label>
                <input id={`quantity-${i.id}`} type="number" min={1} max={i.quantity} disabled={line.remove} value={line.quantity} onChange={(e) => setLine(i.id, { quantity: e.target.value })} />
                {items.length > 1 && (
                  <label className="check">
                    <input type="checkbox" checked={line.remove} onChange={(e) => setLine(i.id, { remove: e.target.checked })} />
                    <span>Bỏ dòng này</span>
                  </label>
                )}
              </div>
            );
          })}
        </>,
      )}
      {section(
        'MONEY',
        <>
          <label htmlFor="change-fee">Phí giao (đồng)</label>
          <input id="change-fee" inputMode="numeric" value={draft.shippingFee} onChange={(e) => set({ shippingFee: e.target.value })} />
          <label htmlFor="change-discount">Giảm cả đơn (đồng)</label>
          <input id="change-discount" inputMode="numeric" value={draft.orderDiscount} onChange={(e) => set({ orderDiscount: e.target.value })} />
          {items
            .filter((i) => !(open.includes('GOODS') && draft.lines[i.id]!.remove))
            .map((i) => (
              <div key={i.id}>
                <label htmlFor={`discount-${i.id}`}>
                  Giảm riêng {i.productName} ({i.sku}) (đồng)
                </label>
                <input id={`discount-${i.id}`} inputMode="numeric" value={draft.lines[i.id]!.lineDiscount} onChange={(e) => setLine(i.id, { lineDiscount: e.target.value })} />
              </div>
            ))}
        </>,
      )}
      {lessGoods && (
        <label className="check">
          <input type="checkbox" checked={draft.noPickup} onChange={(e) => set({ noPickup: e.target.checked })} data-testid="no-pickup" />
          <span>Tôi đã xem trên cổng của hãng: hãng chưa lấy hàng. (Hệ thống không theo dõi được kiện này.)</span>
        </label>
      )}
      <label htmlFor="change-reason">Lý do (ít nhất 3 ký tự, không ghi số điện thoại hay e-mail)</label>
      <input id="change-reason" value={draft.reason} maxLength={500} onChange={(e) => set({ reason: e.target.value })} />
      {'problem' in asked && (
        <p className="muted" data-testid="form-problem">
          {FORM_PROBLEM_TEXT[asked.problem]}
        </p>
      )}
      <button type="submit" disabled={busy || 'problem' in asked || (lessGoods && !draft.noPickup)}>
        Tạo yêu cầu đổi đơn
      </button>
      <WriteNote note={note} />
    </form>
  );
  return (
    <>
      {draft.adding && open.includes('ADDRESS') && (
        <NewAddress
          customerId={order.customerId}
          provinces={provinces}
          onAdded={(a) => {
            setAdded((list) => [...list, a]);
            set({ adding: false, addressId: a.id });
          }}
          onClose={() => set({ adding: false })}
        />
      )}
      {form}
    </>
  );
}
