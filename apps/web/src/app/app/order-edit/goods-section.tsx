'use client';

import Link from 'next/link';
import { useState } from 'react';
import { formatVnd } from '../../../lib/format';
import { EDIT_PROBLEM_TEXT, editErrorText, linePatch, type EditedOrder } from '../../../lib/order-edit';
import { kindText, lineText, type SellableGoods } from '../../../lib/review-queue';
import { useWrite, WriteNote } from '../change-requests/use-write';
import { AddLine } from '../orders/add-line';
import { useTyped } from '../orders/use-typed';
import { AskFirst } from '../review-queue/ask-first';

/** The goods of an order: another quantity or discount, a line less, a line more, and the stock for a line that waits. */
export function GoodsSection({ order, goods, more }: { order: EditedOrder; goods: SellableGoods[]; more?: boolean }) {
  const [removed, setRemoved] = useState('');
  const lines = order.items.filter((i) => i.status !== 'REMOVED');
  return (
    <section className="card" data-testid="goods" aria-label="Hàng trong đơn">
      <h2>Hàng trong đơn</h2>
      {lines.length === 0 && <p>Đơn chưa có món nào.</p>}
      {lines.map((l) => (
        <Line key={l.id} order={order} line={l} goods={goods.find((g) => g.variantId === l.variantId)} last={lines.length === 1} onRemoved={() => setRemoved(`Đã bỏ ${l.productName} (${l.sku}) khỏi đơn.`)} />
      ))}
      <p role="status" className="muted">
        {removed}
      </p>
      <h3>Thêm hàng</h3>
      <p className="muted">Khách đổi màu hay size thì thêm loại mới trước rồi hãy bỏ dòng cũ, để khách không mất cả hai. Dòng mới tính theo giá hôm nay.</p>
      <AddLine order={order} goods={goods} more={more} name="Thêm hàng vào đơn" testId="add-line" />
    </section>
  );
}

interface LineProps {
  order: EditedOrder;
  line: EditedOrder['items'][number];
  /** The same goods in the livestream, for what the line itself does not say. */
  goods: SellableGoods | undefined;
  last: boolean;
  /** This form is gone then. */
  onRemoved: () => void;
}

function Line({ order: { id, status, version }, line, goods, last, onRemoved }: LineProps) {
  const { busy, note, send } = useWrite('set-line', line.id, editErrorText);
  const { text, type } = useTyped({ quantity: String(line.quantity), lineDiscount: line.lineDiscount });
  const patch = linePatch(line, text);
  const waits = line.status === 'WAITLISTED';
  const about = [goods && goods.liveCodes.length > 0 && `Mã live ${goods.liveCodes.join(', ')}`, goods && kindText(goods.attributes), `Đơn giá ${formatVnd(line.unitPrice)}`];
  const field = (key: keyof typeof text, label: string) => (
    <div>
      <label htmlFor={`${key}-${line.id}`}>{label}</label>
      <input id={`${key}-${line.id}`} inputMode="numeric" value={text[key]} onChange={(e) => type(key, e.target.value)} />
    </div>
  );
  return (
    <form
      data-testid={`line-${line.sku}`}
      aria-label={lineText(line)}
      onSubmit={(e) => {
        e.preventDefault();
        if ('body' in patch) void send(patch.body, { version, done: 'Đã lưu dòng này.' });
      }}
    >
      <h3>{lineText(line)}</h3>
      <p className="muted">{about.filter(Boolean).join(' · ')}</p>
      {waits && (
        <p>
          Kho thiếu hàng nên dòng này đang chờ, và cả đơn chờ theo.
          {status === 'DRAFT' && ' Lúc phiên live kết thúc hoặc có phiên bản mới, hàng được chia lại: bình luận trước được trước.'}
        </p>
      )}
      <div className="beside">
        {field('quantity', 'Số lượng')}
        {field('lineDiscount', 'Giảm riêng dòng này (đồng)')}
      </div>
      {'problem' in patch && EDIT_PROBLEM_TEXT[patch.problem] && <p className="error">{EDIT_PROBLEM_TEXT[patch.problem]}</p>}
      <div className="buttons">
        <button type="submit" className="secondary" disabled={busy || 'problem' in patch}>
          Lưu dòng này
        </button>
        {waits && (
          <button type="button" className="secondary" disabled={busy} onClick={() => void send({ quantity: line.quantity }, { version, done: 'Đã lấy được hàng cho dòng này.' })}>
            Thử lấy hàng lại
          </button>
        )}
        {!last && (
          <AskFirst
            label="Bỏ dòng này"
            name={`Bỏ ${line.productName} (${line.sku})`}
            question={`Bỏ ${line.productName} khỏi đơn?`}
            yes="Bỏ khỏi đơn"
            busy={busy}
            onYes={() => void send({}, { version, done: 'Đã bỏ.', name: 'remove-line' }).then((done) => done && onRemoved())}
          />
        )}
      </div>
      {last && (
        <p className="muted">
          Đây là dòng cuối. Khách không lấy gì nữa thì <Link href={`/app/orders/${id}`}>mở trang của đơn để huỷ đơn</Link>.
        </p>
      )}
      <WriteNote note={note} />
    </form>
  );
}
