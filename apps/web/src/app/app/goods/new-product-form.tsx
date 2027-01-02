'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useState } from 'react';
import { emptyVariant, GOODS_PROBLEM_TEXT, newProductBody, productHref, skuHref } from '../../../lib/goods';
import { WriteNote } from '../change-requests/use-write';
import { NewVariantFields } from './new-variant-fields';
import { useGoodsWrite } from './use-goods-write';

const NAMES = ['Màu', 'Size'];

/** A product with at least one variant, in one call. */
export function NewProductForm() {
  const router = useRouter();
  const { busy, note, send } = useGoodsWrite('new-product');
  const [draft, setDraft] = useState({ name: '', description: '', variants: [emptyVariant(NAMES)] });
  const [pressed, setPressed] = useState(false);
  const made = newProductBody(draft);
  const problem = 'problem' in made ? made : null;
  const last = draft.variants[draft.variants.length - 1]!;
  return (
    <form
      className="card"
      data-testid="new-product"
      aria-label="Hàng mới"
      onSubmit={(e) => {
        e.preventDefault();
        setPressed(true);
        if ('body' in made) void send(made.body, { done: 'Đã lưu.' }).then((done) => done?.id && router.push(productHref(done.id)));
      }}
    >
      <label htmlFor="product-name">Tên hàng</label>
      <input id="product-name" maxLength={200} value={draft.name} onChange={(e) => setDraft({ ...draft, name: e.target.value })} />
      <label htmlFor="product-description">Mô tả (không bắt buộc)</label>
      <textarea id="product-description" rows={3} maxLength={5000} value={draft.description} onChange={(e) => setDraft({ ...draft, description: e.target.value })} />
      {draft.variants.map((v, n) => (
        <fieldset key={n}>
          <legend>Loại {n + 1}</legend>
          <NewVariantFields id={String(n)} draft={v} onChange={(to) => setDraft({ ...draft, variants: draft.variants.map((old, at) => (at === n ? to : old)) })} />
          {draft.variants.length > 1 && (
            <button type="button" className="secondary" onClick={() => setDraft({ ...draft, variants: draft.variants.filter((_, at) => at !== n) })}>
              Bỏ loại {n + 1}
            </button>
          )}
        </fieldset>
      ))}
      <p className="muted">Mỗi màu, mỗi size là một loại, có SKU và số lượng riêng.</p>
      <div className="buttons">
        {/* The next one is mostly like the last one: another size at the same price. */}
        <button type="button" className="secondary" disabled={draft.variants.length >= 100} onClick={() => setDraft({ ...draft, variants: [...draft.variants, { ...last, sku: '', stock: '' }] })}>
          Thêm một loại
        </button>
        <button type="submit" disabled={busy}>
          Lưu hàng mới
        </button>
      </div>
      {pressed && problem && (
        <p role="alert" className="error" data-testid="problem">
          {problem.at !== undefined && draft.variants.length > 1 && `Loại ${problem.at + 1}: `}
          {GOODS_PROBLEM_TEXT[problem.problem]}
        </p>
      )}
      <WriteNote note={note} />
      {note?.code === 'SKU_ALREADY_EXISTS' && (
        <p>
          {draft.variants.map((v) => (
            <span key={v.sku}>
              <Link href={skuHref(v.sku.trim())}>Tìm {v.sku.trim()}</Link>{' '}
            </span>
          ))}
        </p>
      )}
    </form>
  );
}
