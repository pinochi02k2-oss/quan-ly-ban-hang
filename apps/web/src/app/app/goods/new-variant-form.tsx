'use client';

import Link from 'next/link';
import { useState } from 'react';
import { emptyVariant, GOODS_PROBLEM_TEXT, newVariantBody, skuHref, withNames } from '../../../lib/goods';
import { WriteNote } from '../change-requests/use-write';
import { NewVariantFields } from './new-variant-fields';
import { useGoodsWrite } from './use-goods-write';

/** One more variant of a product, with the attributes that the others have. */
export function NewVariantForm({ productId, names }: { productId: string; names: string[] }) {
  const { busy, note, send } = useGoodsWrite('new-variant', productId);
  const [typed, setDraft] = useState(() => emptyVariant(names));
  const draft = withNames(typed, names);
  const [pressed, setPressed] = useState(false);
  const made = newVariantBody(draft);
  return (
    <form
      className="card"
      data-testid="new-variant"
      aria-label="Thêm một loại"
      onSubmit={(e) => {
        e.preventDefault();
        setPressed(true);
        if ('body' in made)
          void send(made.body, { done: 'Đã thêm loại này.' }).then((done) => {
            if (!done) return;
            setDraft(emptyVariant(names));
            setPressed(false);
          });
      }}
    >
      <NewVariantFields id="new" draft={draft} onChange={setDraft} />
      {pressed && 'problem' in made && (
        <p role="alert" className="error" data-testid="problem">
          {GOODS_PROBLEM_TEXT[made.problem]}
        </p>
      )}
      <button type="submit" className="secondary" disabled={busy}>
        Thêm loại này
      </button>
      <WriteNote note={note} />
      {note?.code === 'SKU_ALREADY_EXISTS' && (
        <p>
          <Link href={skuHref(draft.sku.trim())}>Tìm {draft.sku.trim()}</Link>
        </p>
      )}
    </form>
  );
}
