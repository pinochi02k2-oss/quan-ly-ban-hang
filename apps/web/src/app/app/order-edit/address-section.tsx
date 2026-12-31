'use client';

import Link from 'next/link';
import { useState } from 'react';
import { emptyText, goesThere, NO_ADDRESS, typedOf } from '../../../lib/address-form';
import { sameAddress } from '../../../lib/change-form';
import type { OrderOptions } from '../../../lib/order-changes';
import { addressBody, checkText, editErrorText, editHref, missingText, WITHOUT_ADDRESS_HREF, type EditedOrder, type StoredAddress } from '../../../lib/order-edit';
import type { Place } from '../../../lib/places';
import { useWrite, WriteNote } from '../change-requests/use-write';
import { AddressFields } from '../orders/address-fields';
import { HowItGoesOn } from './how-it-goes-on';

interface Props {
  order: EditedOrder;
  /** The address of the order in one line. */
  now: string;
  buyer: string;
  /** What the buyer has now. */
  stored: StoredAddress[];
  /** The buyer has other orders that are not cancelled. */
  otherOrders: boolean;
  provinces: Place[];
  /** Another order without an address, null when there is none, undefined when that could not be found out. */
  nextId: string | null | undefined;
  next: OrderOptions['versions']['next'];
}

const NOTE = 'address-note';
/** A stable function, so an element gets the keyboard once, when it appears. */
const focus = (element: HTMLElement | null) => element?.focus();

/** Where an order goes: to an address that the buyer has already, to another one, or to the same one written right. */
export function AddressSection({ order, now, buyer, stored, otherOrders, provinces, nextId, next }: Props) {
  const { shipTo } = order;
  const own = stored.find((a) => a.id === shipTo?.addressId);
  /** Without one that is written just like that of the order: it would end approvals and change nothing. */
  const others = stored.filter((a) => a !== own && !sameAddress(shipTo, a));
  /** The form that is open: for another address, or for the stored one that is wrong, by its id. That one is of no use when the order goes elsewhere meanwhile. */
  const [form, setForm] = useState<string | null>(shipTo === null && stored.length === 0 ? 'OTHER' : null);
  const corrects = form !== null && form === own?.id ? own : undefined;
  const open = form === 'OTHER' || corrects !== undefined;
  /** What the page showed when an address was saved. */
  const [before, setBefore] = useState<EditedOrder | null>(null);
  const { busy, note, send } = useWrite('order-address', order.id, editErrorText);
  const save = (body: Record<string, unknown>, name?: 'edit-order') =>
    void send(body, { version: order.version, name, done: corrects && otherOrders ? 'Đã lưu địa chỉ cho đơn này. Đơn khác của khách đã có địa chỉ cũ thì vẫn giữ như cũ: mở từng đơn ở cuối trang để đổi.' : 'Đã lưu địa chỉ.' }).then((done) => {
      if (!done) return;
      setForm(null);
      setBefore(order);
    });
  const goTo = (a: StoredAddress) => save({ addressId: a.id }, 'edit-order');

  const check = checkText(order);
  return (
    <section className="card" data-testid="address" aria-label="Địa chỉ giao">
      <h2>Địa chỉ giao</h2>
      {shipTo && <p data-testid="address-now">{now}</p>}
      {check && (
        <p className={check.blocks ? 'error' : undefined} data-testid="address-check">
          {check.text}
        </p>
      )}
      {!shipTo && nextId && (
        <p>
          <Link href={editHref(nextId)}>Chưa hỏi được khách này, sang đơn thiếu địa chỉ tiếp theo →</Link>
        </p>
      )}
      {own && !sameAddress(shipTo, own) && (
        <p data-testid="address-corrected">
          Địa chỉ này của khách đã được sửa thành: {own.text}.{' '}
          <button type="button" className="secondary" disabled={busy} onClick={() => goTo(own)}>
            Giao đơn này theo địa chỉ đã sửa
          </button>
        </p>
      )}
      {others.length > 0 && (shipTo === null || form === 'OTHER') && (
        <>
          <p>{shipTo ? 'Địa chỉ khác của khách:' : 'Địa chỉ khách đã có:'}</p>
          <ul data-testid="stored-addresses">
            {others.map((a) => (
              <li key={a.id}>
                {a.text}{' '}
                <button type="button" className="secondary" aria-label={`Giao tới ${a.text}`} disabled={busy} onClick={() => goTo(a)}>
                  Giao tới đây
                </button>
              </li>
            ))}
          </ul>
        </>
      )}
      {open ? (
        <AddressForm
          // Begins anew when somebody else has corrected the same address meanwhile: what was typed here would undo that.
          key={corrects ? `${corrects.id} ${corrects.version}` : 'OTHER'}
          order={order}
          buyer={buyer}
          corrects={corrects}
          offersDefault={stored.some((a) => a.isDefault)}
          provinces={provinces}
          busy={busy}
          wrongPhone={note?.code === 'INVALID_PHONE'}
          onSave={save}
          onClose={stored.length > 0 || shipTo ? () => setForm(null) : undefined}
        />
      ) : (
        <div className="buttons">
          <button type="button" className="secondary" onClick={() => setForm('OTHER')}>
            {shipTo ? 'Giao đơn này tới nơi khác' : 'Nhập địa chỉ khác'}
          </button>
          {own && (
            <button type="button" className="secondary" onClick={() => setForm(own.id)}>
              Địa chỉ này bị sai, sửa lại
            </button>
          )}
        </div>
      )}
      <WriteNote id={NOTE} note={note} />
      {before !== null && before !== order && <AfterSaving order={order} nextId={nextId} next={next} />}
    </section>
  );
}

/** On to the next order without an address, or how this one goes on. The link gets the keyboard, unless there is something about the address to look at. */
export function AfterSaving({ order, nextId, next }: Pick<Props, 'order' | 'nextId' | 'next'>) {
  if (nextId === null) return <p data-testid="address-saved">Không còn đơn nào thiếu địa chỉ. {missingText(order) === null && <HowItGoesOn next={next} />}</p>;
  return (
    <p data-testid="address-saved">
      <Link href={nextId ? editHref(nextId) : WITHOUT_ADDRESS_HREF} ref={checkText(order) ? undefined : focus}>
        {nextId ? 'Đơn thiếu địa chỉ tiếp theo →' : 'Danh sách đơn thiếu địa chỉ →'}
      </Link>
    </p>
  );
}

interface FormProps {
  order: EditedOrder;
  buyer: string;
  /** The stored address that is wrong; none for another one. */
  corrects: StoredAddress | undefined;
  /** The buyer has a default address, so somebody can choose this one instead. */
  offersDefault: boolean;
  provinces: Place[];
  busy: boolean;
  wrongPhone: boolean;
  onSave: (body: Record<string, unknown>) => void;
  onClose: (() => void) | undefined;
}

export function AddressForm({ order, buyer, corrects, offersDefault, provinces, busy, wrongPhone, onSave, onClose }: FormProps) {
  const [typed, setTyped] = useState(corrects ? typedOf(corrects) : NO_ADDRESS);
  const [isDefault, setDefault] = useState(false);
  const missing = emptyText(typed) ?? (goesThere(order.shipTo, typed) && !isDefault ? 'Đơn đang giao tới đúng địa chỉ này.' : null);
  const title = corrects ? 'Sửa địa chỉ này' : `Địa chỉ mới của ${buyer}`;
  return (
    <form
      data-testid="address-form"
      aria-label={title}
      onSubmit={(e) => {
        e.preventDefault();
        if (!missing) onSave(addressBody(typed, isDefault, corrects));
      }}
    >
      <h3>{title}</h3>
      {corrects && <p className="muted">Sửa cho đơn này và cho các đơn sau của khách. Đơn khác đã có địa chỉ này thì vẫn giữ như cũ.</p>}
      <AddressFields id="address" value={typed} onChange={(change) => setTyped((t) => ({ ...t, ...change }))} provinces={provinces} wrongPhone={wrongPhone ? NOTE : undefined} />
      {offersDefault && !corrects?.isDefault && (
        <label className="check">
          <input type="checkbox" checked={isDefault} onChange={(e) => setDefault(e.target.checked)} />
          <span>Dùng địa chỉ này cho cả các đơn sau của khách</span>
        </label>
      )}
      {missing && <p className="muted">{missing}</p>}
      <div className="buttons">
        <button type="submit" disabled={busy || missing !== null}>
          {corrects ? 'Lưu địa chỉ đã sửa' : order.shipTo ? 'Thay địa chỉ của đơn' : 'Lưu địa chỉ'}
        </button>
        {onClose && (
          <button type="button" className="secondary" disabled={busy} onClick={onClose}>
            Thôi
          </button>
        )}
      </div>
    </form>
  );
}
