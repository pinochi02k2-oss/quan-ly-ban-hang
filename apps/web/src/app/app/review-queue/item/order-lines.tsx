'use client';

import { useState } from 'react';
import { boxText, goodsText, lineByHand, linesOf, lineText, reviewErrorText, typedQuantity, type BuyerOrder, type GoodsChoice, type TypedOver } from '../../../../lib/review-queue';
import { useWrite, WriteNote } from '../../change-requests/use-write';
import { AskFirst } from '../ask-first';

/** The lines of an order that can still be changed: another quantity, a line less, a line more. Each goes at once, with the version that the page shows. */
export function OrderLines({ order, goods }: { order: BuyerOrder; goods: GoodsChoice[] }) {
  return (
    <>
      {linesOf(order).map((l) => (
        <Line key={l.id} line={l} version={order.version} />
      ))}
      <AddLine order={order} goods={goods} />
    </>
  );
}

function Line({ line, version }: { line: BuyerOrder['lines'][number]; version: number }) {
  const change = useWrite('set-line', line.id, reviewErrorText);
  const remove = useWrite('remove-line', line.id, reviewErrorText);
  const [typed, setTyped] = useState<TypedOver | null>(null);
  const text = boxText(typed, line.quantity);
  const quantity = typedQuantity(text);
  const busy = change.busy || remove.busy;
  return (
    <form
      data-testid={`line-${line.sku}`}
      aria-label={line.productName}
      onSubmit={(e) => {
        e.preventDefault();
        if (quantity) void change.send({ quantity }, { version, done: 'Đã đổi số lượng.' });
      }}
    >
      <label htmlFor={`quantity-${line.id}`}>{lineText(line)}</label>
      <input id={`quantity-${line.id}`} inputMode="numeric" value={text} onChange={(e) => setTyped({ over: line.quantity, text: e.target.value })} />
      <div className="buttons">
        <button type="submit" className="secondary" disabled={busy || quantity === null || quantity === line.quantity}>
          Đổi số lượng
        </button>
        <AskFirst label="Bỏ dòng này" question={`Bỏ ${line.productName} khỏi đơn?`} yes="Bỏ khỏi đơn" busy={busy} onYes={() => void remove.send({}, { version, done: 'Đã bỏ.' })} />
      </div>
      <WriteNote note={change.note} />
      <WriteNote note={remove.note} />
    </form>
  );
}

const NOTHING = { variantId: '', typed: '1' };

function AddLine({ order, goods }: { order: BuyerOrder; goods: GoodsChoice[] }) {
  const { busy, note, send } = useWrite('add-line', order.id, reviewErrorText);
  const [{ variantId, typed }, setLine] = useState(NOTHING);
  const set = (change: Partial<typeof NOTHING>) => setLine((l) => ({ ...l, ...change }));
  const { body, short } = lineByHand(order.status, goods.find((g) => g.variantId === variantId), typed);
  return (
    <form
      data-testid={`add-line-${order.no}`}
      aria-label={`Thêm hàng vào đơn thứ ${order.no}`}
      onSubmit={(e) => {
        e.preventDefault();
        if (body) void send(body, { version: order.version, done: 'Đã thêm vào đơn.' }).then((done) => done && setLine(NOTHING));
      }}
    >
      <label htmlFor={`add-${order.id}`}>Thêm hàng bằng tay</label>
      <select id={`add-${order.id}`} value={variantId} onChange={(e) => set({ variantId: e.target.value })}>
        <option value="">Chọn hàng</option>
        {goods.map((g) => (
          <option key={g.variantId} value={g.variantId}>
            {goodsText(g)}
          </option>
        ))}
      </select>
      <label htmlFor={`add-quantity-${order.id}`}>Số lượng</label>
      <input id={`add-quantity-${order.id}`} inputMode="numeric" value={typed} onChange={(e) => set({ typed: e.target.value })} />
      {short && <p className="error">{short}</p>}
      <button type="submit" className="secondary" disabled={busy || body === null}>
        Thêm vào đơn
      </button>
      <WriteNote note={note} />
    </form>
  );
}
