'use client';

import { useState } from 'react';
import type { NewVariantDraft } from '../../../lib/goods';
import { Fields, type Field } from './variant-fields';

/** The fields of a variant that is not there yet. Somebody can give it one more attribute, such as "chất liệu". */
export function NewVariantFields({ id, draft, onChange }: { id: string; draft: NewVariantDraft; onChange: (draft: NewVariantDraft) => void }) {
  const [more, setMore] = useState('');
  const field = (key: 'sku' | 'price' | 'stock' | 'weightG', label: string, other: Partial<Field> = {}): Field => ({ key, label, value: draft[key], onChange: (text) => onChange({ ...draft, [key]: text }), ...other });
  const name = more.trim();
  const mayAdd = name !== '' && !Object.keys(draft.attributes).some((n) => n.toLowerCase() === name.toLowerCase()) && Object.keys(draft.attributes).length < 10;
  return (
    <>
      <Fields
        id={id}
        fields={[
          field('sku', 'SKU (mã riêng của loại này)', { maxLength: 64 }),
          ...Object.entries(draft.attributes).map(([n, value], at): Field => ({ key: `attribute-${at}`, label: n, value, maxLength: 100, onChange: (text) => onChange({ ...draft, attributes: { ...draft.attributes, [n]: text } }) })),
          field('price', 'Giá bán (đồng)', { numeric: true }),
          field('stock', 'Số lượng trong kho', { numeric: true }),
          field('weightG', 'Cân nặng (gam, không bắt buộc)', { numeric: true }),
        ]}
      />
      <details>
        <summary>Thêm đặc điểm khác, ví dụ chất liệu</summary>
        <label htmlFor={`more-${id}`}>Tên đặc điểm</label>
        <input id={`more-${id}`} maxLength={40} value={more} onChange={(e) => setMore(e.target.value)} />
        <button
          type="button"
          className="secondary"
          disabled={!mayAdd}
          onClick={() => {
            onChange({ ...draft, attributes: { ...draft.attributes, [name]: '' } });
            setMore('');
          }}
        >
          Thêm ô này
        </button>
      </details>
    </>
  );
}
