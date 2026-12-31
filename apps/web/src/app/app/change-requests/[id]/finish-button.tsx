'use client';

import { useWrite, WriteNote } from '../use-write';

/** For a cancellation with nothing left in its way. The system ends it by itself; this is for the case that it did not. */
export function FinishButton({ requestId }: { requestId: string }) {
  const { busy, note, send } = useWrite('finish', requestId);
  return (
    <>
      <button type="button" disabled={busy} onClick={() => void send({}, { done: 'Đã kiểm tra lại.' })}>
        Hoàn tất
      </button>
      <WriteNote note={note} />
    </>
  );
}
