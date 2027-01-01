'use client';

import { useEffect, useState } from 'react';
import { ADDRESS_LABEL, findPlaces, foundText, typedPlace, type TypedAddress } from '../../../lib/address-form';
import type { Place } from '../../../lib/places';

interface Props {
  /** In front of the ids of the fields. */
  id: string;
  value: TypedAddress;
  onChange: (change: Partial<TypedAddress>) => void;
  provinces: Place[];
  /** The id of the text that says why the phone number was refused. */
  wrongPhone?: string;
}

/** The fields of an address, inside the form of the caller. The first one takes the keyboard. */
export function AddressFields({ id, value, onChange, provinces, wrongPhone }: Props) {
  const { wards, failed, again } = useWards(value.provinceCode);
  return (
    <>
      <label htmlFor={`${id}-recipientName`}>{ADDRESS_LABEL.recipientName}</label>
      <input id={`${id}-recipientName`} autoFocus autoComplete="off" maxLength={200} value={value.recipientName} onChange={(e) => onChange({ recipientName: e.target.value })} />
      <label htmlFor={`${id}-phone`}>{ADDRESS_LABEL.phone}</label>
      <input
        id={`${id}-phone`}
        inputMode="tel"
        autoComplete="off"
        maxLength={20}
        aria-invalid={wrongPhone !== undefined}
        aria-describedby={wrongPhone}
        value={value.phone}
        onChange={(e) => onChange({ phone: e.target.value })}
      />
      <PlaceField id={`${id}-provinceCode`} label={ADDRESS_LABEL.provinceCode} places={provinces} value={value.provinceCode} onChange={(provinceCode) => onChange({ provinceCode, wardCode: '' })} />
      <PlaceField key={value.provinceCode} id={`${id}-wardCode`} label={ADDRESS_LABEL.wardCode} places={wards} value={value.wardCode} onChange={(wardCode) => onChange({ wardCode })} />
      {failed && (
        <p role="alert" className="error">
          Chưa tải được danh sách phường, xã.{' '}
          <button type="button" className="secondary" onClick={again}>
            Tải lại danh sách
          </button>
        </p>
      )}
      <label htmlFor={`${id}-line`}>{ADDRESS_LABEL.line}</label>
      <input id={`${id}-line`} autoComplete="off" maxLength={500} value={value.line} onChange={(e) => onChange({ line: e.target.value })} />
    </>
  );
}

/** The wards of a province, null as long as they are on their way. An answer for a province that somebody has left meanwhile does not count. */
function useWards(province: string): { wards: Place[] | null; failed: boolean; again: () => void } {
  const [loaded, setLoaded] = useState<{ province: string; wards: Place[] | null }>({ province: '', wards: null });
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!province) return;
    let left = false;
    void fetch(`/bff/wards?province=${province}`)
      .then((r) => (r.ok ? (r.json() as Promise<{ items: Place[] }>) : null))
      .catch(() => null)
      .then((answer) => {
        if (!left) setLoaded({ province, wards: answer?.items ?? null });
      });
    return () => {
      left = true;
    };
  }, [province, attempt]);
  if (!province) return { wards: [], failed: false, again: () => undefined };
  const failed = loaded.province === province && loaded.wards === null;
  return { wards: loaded.province === province ? (loaded.wards ?? []) : null, failed, again: () => setAttempt((n) => n + 1) };
}

/**
 * A list of places with a box above it that shortens it while somebody types: every name begins with "Phường" or "Xã", so typing into the
 * list itself finds nothing. As long as something stands in the box, only what it leaves is chosen, so nobody saves the place that was there
 * before. That holds for a list that comes after the typing, too. Enter never sends the form from here.
 */
function PlaceField({ id, label, places, value, onChange }: { id: string; label: string; places: Place[] | null; value: string; onChange: (code: string) => void }) {
  const [typed, setTyped] = useState('');
  const found = findPlaces(places ?? [], typed);
  const meant = typedPlace(typed, found);
  useEffect(() => {
    if (meant !== null && meant !== value) onChange(meant);
  });
  const unknown = value !== '' && !found.some((p) => p.code === value);
  return (
    <>
      <label htmlFor={id}>{label}</label>
      <input
        id={`${id}-find`}
        aria-label={`Tìm ${label.toLowerCase()}`}
        aria-describedby={`${id}-found`}
        placeholder="Gõ để tìm, không cần dấu"
        autoComplete="off"
        disabled={places?.length === 0}
        value={typed}
        onChange={(e) => setTyped(e.target.value)}
        onKeyDown={(e) => e.key === 'Enter' && e.preventDefault()}
      />
      <p id={`${id}-found`} role="status" className="muted">
        {foundText(typed, places, found)}
      </p>
      <select
        id={id}
        value={value}
        disabled={!places?.length}
        onChange={(e) => {
          setTyped('');
          onChange(e.target.value);
        }}
      >
        <option value="">Chọn</option>
        {unknown && <option value={value}>{places === null ? 'Đang tải…' : `Mã ${value}${places.length > 0 ? ', không có trong danh mục hiện nay' : ''}`}</option>}
        {found.map((p) => (
          <option key={p.code} value={p.code}>
            {p.fullName}
          </option>
        ))}
      </select>
    </>
  );
}
