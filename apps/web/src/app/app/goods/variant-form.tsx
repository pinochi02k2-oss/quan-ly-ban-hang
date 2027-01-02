'use client';

import { useState } from 'react';
import { GOODS_PROBLEM_TEXT, leftText, typedStockChange, variantPatch, variantText, type Variant } from '../../../lib/goods';
import { WriteNote } from '../change-requests/use-write';
import { useTyped } from '../orders/use-typed';
import { AskFirst } from '../review-queue/ask-first';
import { useGoodsWrite } from './use-goods-write';
import { Fields, type Field } from './variant-fields';

/**
 * One variant: price, attributes, weight, and the stock as pieces more or less. What is typed for the stock counts for the version that it was
 * typed for: after any change of the variant it is gone. Otherwise somebody who presses again after a lost answer would add the pieces twice.
 */
export function VariantForm({ variant: v, names }: { variant: Variant; names: string[] }) {
  const { busy, note, send } = useGoodsWrite('edit-variant', v.id);
  const attributes = Object.fromEntries(names.map((n) => [`a:${n}`, v.attributes[n] ?? '']));
  const { text, type } = useTyped<string>({ price: v.price, weightG: v.weightG === null ? '' : String(v.weightG), ...attributes });
  const [stock, setStock] = useState({ version: v.version, text: '' });
  const stockChange = stock.version === v.version ? stock.text : '';
  const patch = variantPatch(v, { price: text.price!, weightG: text.weightG!, attributes: Object.fromEntries(names.map((n) => [n, text[`a:${n}`]!])), stockChange });
  const change = typedStockChange(stockChange);
  const field = (key: string, label: string, other: Partial<Field> = {}): Field => ({ key, label, value: text[key]!, onChange: (to) => type(key, to), ...other });
  return (
    <form
      className="card"
      data-testid={`variant-${v.sku}`}
      aria-label={variantText(v)}
      onSubmit={(e) => {
        e.preventDefault();
        if ('body' in patch) void send(patch.body, { version: v.version, done: 'Đã lưu.' });
      }}
    >
      <h3>
        {variantText(v)} {v.status === 'archived' && <span className="badge">Ngừng bán</span>}
      </h3>
      <p className={v.sellableQty > 0 ? undefined : 'error'}>
        <strong>{leftText(v.sellableQty)}</strong>
        {change ? `, lưu xong còn ${(v.sellableQty + change).toLocaleString('vi-VN')}` : ''}
      </p>
      <Fields
        id={v.id}
        fields={[
          { key: 'stock', label: 'Thêm hoặc bớt (ví dụ +5, -3)', value: stockChange, onChange: (to) => setStock({ version: v.version, text: to }) },
          field('price', 'Giá bán (đồng)', { numeric: true }),
          ...names.map((n) => field(`a:${n}`, n, { maxLength: 100 })),
          field('weightG', 'Cân nặng (gam)', { numeric: true }),
        ]}
      />
      {'problem' in patch && GOODS_PROBLEM_TEXT[patch.problem] && <p className="error">{GOODS_PROBLEM_TEXT[patch.problem]}</p>}
      <div className="buttons">
        <button type="submit" className="secondary" disabled={busy || 'problem' in patch}>
          Lưu loại này
        </button>
        {v.status === 'active' ? (
          <AskFirst
            label="Ngừng bán loại này"
            name={`Ngừng bán ${variantText(v)}`}
            question="Ngừng bán loại này? Đơn đã có thì giữ nguyên, nhưng không ai đặt thêm được nữa. Sau này bán lại được."
            yes="Ngừng bán"
            busy={busy}
            onYes={() => void send({ status: 'archived' }, { version: v.version, done: 'Đã ngừng bán loại này.' })}
          />
        ) : (
          <button type="button" className="secondary" disabled={busy} onClick={() => void send({ status: 'active' }, { version: v.version, done: 'Đã bán lại loại này.' })}>
            Bán lại loại này
          </button>
        )}
      </div>
      <WriteNote note={note} />
    </form>
  );
}
