'use client';

import { linesOf, lineText, reviewErrorText, typedQuantity, type BuyerOrder, type GoodsChoice } from '../../../../lib/review-queue';
import { useWrite, WriteNote } from '../../change-requests/use-write';
import { AddLine } from '../../orders/add-line';
import { useTyped } from '../../orders/use-typed';
import { AskFirst } from '../ask-first';

/** The lines of an order that can still be changed: another quantity, a line less, a line more. Each goes at once, with the version that the page shows. Inside a `KeepsTyped`. */
export function OrderLines({ order, goods }: { order: BuyerOrder; goods: GoodsChoice[] }) {
  return (
    <>
      {linesOf(order).map((l) => (
        <Line key={l.id} line={l} version={order.version} />
      ))}
      <AddLine order={order} goods={goods} name={`Thêm hàng vào đơn thứ ${order.no}`} testId={`add-line-${order.no}`} />
    </>
  );
}

function Line({ line, version }: { line: BuyerOrder['lines'][number]; version: number }) {
  const change = useWrite('set-line', line.id, reviewErrorText);
  const remove = useWrite('remove-line', line.id, reviewErrorText);
  const { text, type } = useTyped({ quantity: String(line.quantity) });
  const quantity = typedQuantity(text.quantity);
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
      <input id={`quantity-${line.id}`} inputMode="numeric" value={text.quantity} onChange={(e) => type('quantity', e.target.value)} />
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
