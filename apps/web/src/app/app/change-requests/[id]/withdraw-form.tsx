'use client';

import { useState } from 'react';
import { useWrite, WriteNote } from '../use-write';

/** Takes a request back that nobody has decided about. */
export function WithdrawForm({ requestId }: { requestId: string }) {
  const { busy, note, send } = useWrite('withdraw', requestId);
  const [reason, setReason] = useState('');
  return (
    <details data-testid="withdraw">
      <summary>Rút lại yêu cầu</summary>
      <form
        aria-label="Rút lại yêu cầu"
        onSubmit={(e) => {
          e.preventDefault();
          void send({ reason: reason.trim() }, { done: 'Đã rút lại yêu cầu.' });
        }}
      >
        <label htmlFor="withdraw-reason">Lý do (ít nhất 3 ký tự, không ghi số điện thoại hay e-mail)</label>
        <input id="withdraw-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        <button type="submit" className="secondary" disabled={busy || reason.trim().length < 3}>
          Rút lại
        </button>
      </form>
      <WriteNote note={note} />
    </details>
  );
}
