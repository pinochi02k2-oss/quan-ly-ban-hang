'use client';

import { useRef, useState } from 'react';
import { addressText } from '../../../../../lib/change-form';
import type { Place } from '../../../../../lib/places';
import { useWrite, WriteNote } from '../../../change-requests/use-write';

/** An address as the form of the change offers it. */
export interface AddressChoice {
  id: string;
  text: string;
}
const EMPTY = { recipientName: '', phone: '', provinceCode: '', wardCode: '', line: '' };

/** One more address of the buyer, kept with the customer. A form of its own beside the one of the change, so Enter in it saves the address. */
export function NewAddress({ customerId, provinces, onAdded, onClose }: { customerId: string; provinces: Place[]; onAdded: (a: AddressChoice) => void; onClose: () => void }) {
  const { busy, note, refuse, send } = useWrite('new-address', customerId);
  const [typed, setTyped] = useState(EMPTY);
  const [wards, setWards] = useState<Place[]>([]);
  const set = (change: Partial<typeof EMPTY>) => setTyped((t) => ({ ...t, ...change }));
  const chosen = useRef('');
  const complete = Object.values(typed).every((v) => v.trim());

  async function choose(provinceCode: string) {
    chosen.current = provinceCode;
    set({ provinceCode, wardCode: '' });
    setWards([]);
    if (!provinceCode) return;
    const res = await fetch(`/bff/wards?province=${provinceCode}`).catch(() => null);
    const items = res?.ok ? ((await res.json()) as { items: Place[] }).items : null;
    if (chosen.current !== provinceCode) return; // another province was chosen meanwhile
    if (items) setWards(items);
    else refuse('WARDS_NOT_LOADED');
  }
  async function add() {
    if (!complete) return;
    const made = await send({ ...typed }, { done: 'Đã lưu địa chỉ.' });
    const name = (list: Place[], code: string) => list.find((p) => p.code === code)?.fullName;
    if (made?.id) onAdded({ id: made.id, text: addressText(typed, [typed.line, name(wards, typed.wardCode), name(provinces, typed.provinceCode)].join(', ')) });
  }

  const field = (key: 'recipientName' | 'phone' | 'line', text: string, first = false) => (
    <>
      <label htmlFor={`new-${key}`}>{text}</label>
      <input id={`new-${key}`} autoFocus={first} value={typed[key]} onChange={(e) => set({ [key]: e.target.value })} />
    </>
  );
  const choice = (key: 'provinceCode' | 'wardCode', text: string, list: Place[], onChange: (code: string) => void) => (
    <>
      <label htmlFor={`new-${key}`}>{text}</label>
      <select id={`new-${key}`} value={typed[key]} disabled={list.length === 0} onChange={(e) => onChange(e.target.value)}>
        <option value="">Chọn</option>
        {list.map((p) => (
          <option key={p.code} value={p.code}>
            {p.fullName}
          </option>
        ))}
      </select>
    </>
  );
  return (
    <form
      className="card"
      data-testid="new-address"
      aria-label="Địa chỉ mới của khách"
      onSubmit={(e) => {
        e.preventDefault();
        void add();
      }}
    >
      <h2>Địa chỉ mới của khách</h2>
      {field('recipientName', 'Người nhận', true)}
      {field('phone', 'Số điện thoại')}
      {choice('provinceCode', 'Tỉnh, thành phố', provinces, (code) => void choose(code))}
      {choice('wardCode', 'Phường, xã', wards, (wardCode) => set({ wardCode }))}
      {field('line', 'Số nhà, tên đường')}
      <div className="buttons">
        <button type="submit" disabled={busy || !complete}>
          Lưu địa chỉ này cho khách
        </button>
        <button type="button" className="secondary" disabled={busy} onClick={onClose}>
          Thôi, không thêm
        </button>
      </div>
      <WriteNote note={note} />
    </form>
  );
}
