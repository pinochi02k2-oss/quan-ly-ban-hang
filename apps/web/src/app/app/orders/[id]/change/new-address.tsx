'use client';

import { useState } from 'react';
import { emptyText, NO_ADDRESS } from '../../../../../lib/address-form';
import { addressText } from '../../../../../lib/change-form';
import type { Place } from '../../../../../lib/places';
import { useWrite, WriteNote } from '../../../change-requests/use-write';
import { AddressFields } from '../../address-fields';

/** An address as the form of the change offers it. */
export interface AddressChoice {
  id: string;
  text: string;
}

/** One more address of the buyer, kept with the customer. A form of its own beside the one of the change, so Enter in it saves the address. */
export function NewAddress({ customerId, provinces, onAdded, onClose }: { customerId: string; provinces: Place[]; onAdded: (a: AddressChoice) => void; onClose: () => void }) {
  const { busy, note, send } = useWrite('new-address', customerId);
  const [typed, setTyped] = useState(NO_ADDRESS);
  const empty = emptyText(typed);
  return (
    <form
      className="card"
      data-testid="new-address"
      aria-label="Địa chỉ mới của khách"
      onSubmit={(e) => {
        e.preventDefault();
        if (empty) return;
        // Without the ward and the province: the page has their names after its refresh.
        void send({ ...typed }, { done: 'Đã lưu địa chỉ.' }).then((made) => made?.id && onAdded({ id: made.id, text: addressText(typed, typed.line) }));
      }}
    >
      <h2>Địa chỉ mới của khách</h2>
      <AddressFields id="new" value={typed} onChange={(change) => setTyped((t) => ({ ...t, ...change }))} provinces={provinces} wrongPhone={note?.code === 'INVALID_PHONE' ? 'new-note' : undefined} />
      {empty && <p className="muted">{empty}</p>}
      <div className="buttons">
        <button type="submit" disabled={busy || empty !== null}>
          Lưu địa chỉ này cho khách
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>
          Thôi, không thêm
        </button>
      </div>
      <WriteNote id="new-note" note={note} />
    </form>
  );
}
