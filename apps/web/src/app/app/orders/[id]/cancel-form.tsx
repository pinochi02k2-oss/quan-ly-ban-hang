'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { whatHappens } from '../../../../lib/order-changes';
import { useWrite, WriteNote } from '../../change-requests/use-write';

/** Cancels an order that no carrier has any more, or asks for the cancellation of one that a carrier has. */
export function CancelForm({ orderId, version, direct, parcelState }: { orderId: string; version: number; direct: boolean; parcelState?: string }) {
  const router = useRouter();
  const { busy, note, send } = useWrite(direct ? 'cancel-order' : 'ask-cancellation', orderId);
  const [reason, setReason] = useState('');
  async function submit() {
    const said = reason.trim();
    const made = direct ? await send({ reason: said }, { version, done: 'Đơn đã huỷ.' }) : await send({ orderVersion: version, reason: said }, { done: 'Đã tạo yêu cầu.' });
    if (!direct && made?.id) router.push(`/app/change-requests/${made.id}`);
  }
  return (
    <form
      data-testid="cancel-form"
      aria-label="Huỷ đơn"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3>Huỷ đơn</h3>
      <p className="muted">{whatHappens(direct ? 'CANCEL_NOW' : 'ASK_CANCELLATION', parcelState)}</p>
      <label htmlFor="cancel-reason">Lý do (ít nhất 3 ký tự, không ghi số điện thoại hay e-mail)</label>
      <input id="cancel-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      <button type="submit" className="danger" disabled={busy || reason.trim().length < 3}>
        {direct ? 'Huỷ đơn' : 'Tạo yêu cầu huỷ đơn'}
      </button>
      <WriteNote note={note} />
    </form>
  );
}
