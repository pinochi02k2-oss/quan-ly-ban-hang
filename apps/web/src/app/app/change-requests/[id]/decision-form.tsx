'use client';

import { useState } from 'react';
import { whatHappens } from '../../../../lib/order-changes';
import { useWrite, WriteNote } from '../use-write';

/** Approves a request or turns it down. Only a second person with the role can; the API checks both. */
export function DecisionForm({ requestId, cancels, parcelState }: { requestId: string; cancels: boolean; parcelState: string }) {
  const { busy, note, refuse, send } = useWrite('decide', requestId);
  const [text, setText] = useState('');
  const decide = (decision: 'APPROVE' | 'REJECT') => {
    const said = text.trim();
    if (decision === 'REJECT' && !said) return refuse('NOTE_REQUIRED');
    void send({ decision, note: said || null }, { done: decision === 'APPROVE' ? 'Đã duyệt.' : 'Đã từ chối.' });
  };
  return (
    <form className="card" data-testid="decision-form" aria-label="Duyệt yêu cầu" onSubmit={(e) => e.preventDefault()}>
      <h2>Duyệt</h2>
      <p className="muted">{whatHappens(cancels ? 'DECIDE_CANCELLATION' : 'DECIDE_CHANGE', parcelState)}</p>
      <label htmlFor="decision-note">Ghi chú (bắt buộc khi từ chối, không ghi số điện thoại hay e-mail)</label>
      <input id="decision-note" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
      <div className="buttons">
        <button type="button" disabled={busy} onClick={() => decide('APPROVE')}>
          Duyệt
        </button>
        <button type="button" className="danger" disabled={busy} onClick={() => decide('REJECT')}>
          Từ chối
        </button>
      </div>
      <WriteNote note={note} />
    </form>
  );
}
