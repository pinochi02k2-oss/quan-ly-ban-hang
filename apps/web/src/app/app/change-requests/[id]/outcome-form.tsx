'use client';

import { useState } from 'react';
import { needsCod, typedVnd, type OutcomeChoice } from '../../../../lib/change-form';
import { checkEvidence, toBase64 } from '../../../../lib/evidence';
import { formatVnd } from '../../../../lib/format';
import { PART_LABEL, type Part } from '../../../../lib/order-changes';
import { useWrite, WriteNote } from '../use-write';

/** Writes down what came of one part of a change, or without a part of a cancellation, at the carrier. LSC never calls the carrier for it. */
export function OutcomeForm({ requestId, choices, part, codNow }: { requestId: string; choices: readonly OutcomeChoice[]; part?: Part; codNow: string }) {
  const { busy, note, refuse, send } = useWrite(part ? 'change-outcome' : 'cancellation-outcome', requestId);
  const [key, setKey] = useState('');
  const [cod, setCod] = useState('');
  const [text, setText] = useState('');
  const [noPickup, setNoPickup] = useState(false);
  const [file, setFile] = useState<File | null>(null);
  const choice = choices.find((c) => c.key === key);
  const withCod = choice !== undefined && part !== undefined && needsCod(part, choice);
  const withStatement = choice?.body.parcelEnd === 'CANCELLED';
  const ready = choice && (!withCod || typedVnd(cod) !== null) && (!withStatement || noPickup) && (!choice.file || file !== null);
  const name = part ?? 'parcel';

  /** Another result starts empty: what was typed or stated for the one before does not belong to it. */
  function choose(next: string) {
    setKey(next);
    setCod('');
    setText('');
    setNoPickup(false);
    setFile(null);
  }
  async function submit() {
    if (!choice || !ready) return;
    let evidence = null;
    if (choice.file && file) {
      const check = checkEvidence(file);
      if (!check.ok) return refuse(check.code);
      evidence = { contentType: file.type, base64: toBase64(await file.arrayBuffer()) };
    }
    const said = text.trim() || null;
    const body = part ? { part, ...choice.body, codOnPortal: withCod ? typedVnd(cod) : null, note: said } : { ...choice.body, ...(withStatement ? { noPickupOnPortal: true } : {}), note: said, evidence };
    if (await send(body, { done: 'Đã ghi kết quả.' })) choose('');
  }

  return (
    <form
      data-testid={`outcome-${name}`}
      aria-label={part ? `Kết quả: ${PART_LABEL[part]}` : 'Kết quả huỷ vận đơn'}
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <label htmlFor={`outcome-${name}`}>Kết quả</label>
      <select id={`outcome-${name}`} value={key} onChange={(e) => choose(e.target.value)}>
        <option value="">Chọn kết quả</option>
        {choices.map((c) => (
          <option key={c.key} value={c.key}>
            {c.label}
          </option>
        ))}
      </select>
      {withCod && (
        <>
          <label htmlFor={`cod-${name}`}>COD mà cổng của hãng đang hiện (COD của đơn giờ là {formatVnd(codNow)})</label>
          <input id={`cod-${name}`} inputMode="numeric" value={cod} onChange={(e) => setCod(e.target.value)} />
        </>
      )}
      {withStatement && (
        <label className="check">
          <input type="checkbox" checked={noPickup} onChange={(e) => setNoPickup(e.target.checked)} />
          <span>Tôi đã xem trên cổng của hãng: hãng chưa lấy hàng.</span>
        </label>
      )}
      {choice?.file && (
        <>
          <label htmlFor={`file-${name}`}>Ảnh chụp màn hình cổng của hãng, hoặc giấy tờ của hãng (PNG, JPEG hoặc PDF, tối đa 2 MB)</label>
          <input key={key} id={`file-${name}`} type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
        </>
      )}
      {choice && (
        <>
          <label htmlFor={`note-${name}`}>Ghi chú (không bắt buộc, không ghi số điện thoại hay e-mail)</label>
          <input id={`note-${name}`} value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
        </>
      )}
      <button type="submit" disabled={busy || !ready}>
        Ghi kết quả
      </button>
      <WriteNote note={note} />
    </form>
  );
}
