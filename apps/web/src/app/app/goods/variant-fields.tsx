import type { ReactNode } from 'react';

export interface Field {
  key: string;
  label: string;
  value: string;
  onChange: (text: string) => void;
  numeric?: boolean;
  maxLength?: number;
}

/** Boxes side by side. `id` keeps the labels of several forms on one page apart. */
export function Fields({ id, fields, children }: { id: string; fields: Field[]; children?: ReactNode }) {
  return (
    <div className="beside">
      {fields.map((f) => (
        <div key={f.key}>
          <label htmlFor={`${f.key}-${id}`}>{f.label}</label>
          <input id={`${f.key}-${id}`} inputMode={f.numeric ? 'numeric' : undefined} autoComplete="off" maxLength={f.maxLength} value={f.value} onChange={(e) => f.onChange(e.target.value)} />
        </div>
      ))}
      {children}
    </div>
  );
}
