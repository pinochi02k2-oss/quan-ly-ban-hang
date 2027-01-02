'use client';

import { GOODS_PROBLEM_TEXT, productDraft, productPatch, type Product } from '../../../lib/goods';
import { WriteNote } from '../change-requests/use-write';
import { useTyped } from '../orders/use-typed';
import { AskFirst } from '../review-queue/ask-first';
import { useGoodsWrite } from './use-goods-write';

/** Name and description of a product, and whether it is sold at all. Only what differs is sent. */
export function ProductForm({ product }: { product: Product }) {
  const { busy, note, send } = useGoodsWrite('edit-product', product.id);
  const { text, type } = useTyped(productDraft(product));
  const patch = productPatch(product, text);
  const { version } = product;
  return (
    <form
      className="card"
      data-testid="product"
      aria-label="Tên và mô tả"
      onSubmit={(e) => {
        e.preventDefault();
        if ('body' in patch) void send(patch.body, { version, done: 'Đã lưu.' });
      }}
    >
      <label htmlFor="product-name">Tên hàng</label>
      <input id="product-name" maxLength={200} value={text.name} onChange={(e) => type('name', e.target.value)} />
      <label htmlFor="product-description">Mô tả</label>
      <textarea id="product-description" rows={3} maxLength={5000} value={text.description} onChange={(e) => type('description', e.target.value)} />
      {'problem' in patch && GOODS_PROBLEM_TEXT[patch.problem] && <p className="error">{GOODS_PROBLEM_TEXT[patch.problem]}</p>}
      <div className="buttons">
        <button type="submit" className="secondary" disabled={busy || 'problem' in patch}>
          Lưu tên và mô tả
        </button>
        {product.status === 'active' ? (
          <AskFirst
            label="Ngừng bán"
            name={`Ngừng bán ${product.name}`}
            question="Ngừng bán cả hàng này? Đơn đã có thì giữ nguyên, nhưng không ai đặt thêm được nữa. Sau này bán lại được."
            yes="Ngừng bán"
            busy={busy}
            onYes={() => void send({ status: 'archived' }, { version, done: 'Đã ngừng bán.' })}
          />
        ) : (
          <button type="button" disabled={busy} onClick={() => void send({ status: 'active' }, { version, done: 'Đã bán lại.' })}>
            Bán lại
          </button>
        )}
      </div>
      <WriteNote note={note} />
    </form>
  );
}
