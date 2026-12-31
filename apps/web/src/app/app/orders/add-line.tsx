'use client';

import { useEffect, useRef, useState } from 'react';
import { addErrorText, foundGoodsText, mayBeAdded, type FoundGoods } from '../../../lib/order-edit';
import { goodsText, lineByHand, type SellableGoods } from '../../../lib/review-queue';
import { useWrite, WriteNote } from '../change-requests/use-write';

const NOTHING = { variantId: '', typed: '1' };

interface Props {
  order: { id: string; status: string; version: number };
  /** Those of the livestream; the search finds the others. */
  goods: SellableGoods[];
  /** The livestream has more than these. */
  more?: boolean;
  /** What the form does, for a page with several orders. */
  name: string;
  testId: string;
}

/** Adds goods to an order: some of its livestream, or what somebody finds in the whole shop. Inside a `KeepsTyped`. */
export function AddLine({ order, goods, more, name, testId }: Props) {
  const { busy, note, send } = useWrite('add-line', order.id, addErrorText);
  const { found, said, find, again } = useGoodsSearch(order.id);
  const [{ variantId, typed }, setLine] = useState(NOTHING);
  const set = (change: Partial<typeof NOTHING>) => setLine((l) => ({ ...l, ...change }));
  // The goods may be in the order already. Whoever presses once more without looking would add them again.
  useEffect(() => {
    if (note && !note.ok && mayBeAdded(note.code)) setLine(NOTHING);
  }, [note]);
  const choice = found ?? goods;
  const { body, short } = lineByHand(order.status, choice.find((g) => g.variantId === variantId), typed);
  return (
    <>
      <SearchForm orderId={order.id} said={said} onSearch={(q) => void find(q).then((items) => items !== undefined && set({ variantId: items?.length === 1 ? items[0]!.variantId : '' }))} />
      <form
        data-testid={testId}
        aria-label={name}
        onSubmit={(e) => {
          e.preventDefault();
          if (!body) return;
          void send(body, { version: order.version, done: 'Đã thêm vào đơn.' }).then((done) => {
            if (done) setLine(NOTHING);
            void again(); // the stock is another one now, or was not what the list said
          });
        }}
      >
        <label htmlFor={`add-${order.id}`}>{found ? 'Hàng tìm thấy' : 'Hàng của phiên live'}</label>
        <select id={`add-${order.id}`} value={variantId} onChange={(e) => set({ variantId: e.target.value })}>
          <option value="">Chọn hàng</option>
          {choice.map((g) => (
            <option key={g.variantId} value={g.variantId}>
              {goodsText(g)}
            </option>
          ))}
        </select>
        {more && !found && <p className="muted">Đây là {goods.length} loại hàng đầu của phiên live. Loại khác thì tìm ở ô trên.</p>}
        <label htmlFor={`add-quantity-${order.id}`}>Số lượng</label>
        <input id={`add-quantity-${order.id}`} inputMode="numeric" value={typed} onChange={(e) => set({ typed: e.target.value })} />
        {short && <p className="error">{short}</p>}
        <button type="submit" className="secondary" disabled={busy || body === null}>
          Thêm vào đơn
        </button>
        <WriteNote note={note} />
      </form>
    </>
  );
}

/** Goods of the whole shop. `found` is null as long as nobody looks for any: then those of the livestream are offered. */
function useGoodsSearch(orderId: string) {
  const [found, setFound] = useState<SellableGoods[] | null>(null);
  const [said, setSaid] = useState('');
  const last = useRef({ turn: 0, q: '' });
  /** What it found; undefined when it found out nothing, or when something else was asked for meanwhile. */
  async function find(q: string): Promise<SellableGoods[] | null | undefined> {
    const turn = last.current.turn + 1;
    last.current = { turn, q };
    const answer = q
      ? await fetch(`/bff/order-goods?${new URLSearchParams({ order: orderId, q }).toString()}`)
          .then((r) => (r.ok ? (r.json() as Promise<FoundGoods>) : null))
          .catch(() => null)
      : undefined;
    if (turn !== last.current.turn) return undefined;
    setSaid(answer === undefined ? '' : foundGoodsText(answer));
    if (answer === null) return undefined;
    const items = answer?.items ?? null;
    setFound(items);
    return items;
  }
  return { found, said, find, again: () => find(last.current.q) };
}

function SearchForm({ orderId, said, onSearch }: { orderId: string; said: string; onSearch: (q: string) => void }) {
  const [typed, setTyped] = useState('');
  return (
    <form
      role="search"
      aria-label="Tìm hàng của shop"
      onSubmit={(e) => {
        e.preventDefault();
        onSearch(typed.trim());
      }}
    >
      <label htmlFor={`find-${orderId}`}>Tìm trong cả shop: tên, SKU, mã live, màu, size (không cần dấu)</label>
      <input id={`find-${orderId}`} type="search" maxLength={100} value={typed} onChange={(e) => setTyped(e.target.value)} />
      <button type="submit" className="secondary">
        Tìm hàng
      </button>
      <p role="status" className="muted">
        {said}
      </p>
    </form>
  );
}
