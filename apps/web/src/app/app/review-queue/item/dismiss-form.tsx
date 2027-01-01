'use client';

import { useState } from 'react';
import { dismissBody, reviewErrorText, type ReviewDetail } from '../../../../lib/review-queue';
import { useWrite, WriteNote } from '../../change-requests/use-write';

/** Closes the comment without goods. */
export function DismissForm({ review: { id, kind, comment } }: { review: Pick<ReviewDetail, 'id' | 'kind' | 'comment'> }) {
  const { busy, note, send } = useWrite('resolve-review', id, reviewErrorText);
  const [text, setText] = useState('');
  return (
    <form
      className="card"
      data-testid="dismiss-form"
      aria-label="Đóng bình luận"
      onSubmit={(e) => {
        e.preventDefault();
        void send(dismissBody(comment.editSeq, text), { done: 'Đã đóng.' });
      }}
    >
      <h2>Đóng bình luận</h2>
      <p className="muted">{kind === 'COMMENT_EDITED' ? 'Đóng khi đơn đã đúng ý khách, hoặc không cần sửa gì.' : 'Đóng thì bình luận này không thêm hàng vào đơn nào.'}</p>
      <label htmlFor="dismiss-note">Ghi chú (không bắt buộc)</label>
      <input id="dismiss-note" value={text} maxLength={500} onChange={(e) => setText(e.target.value)} />
      <button type="submit" className="secondary" disabled={busy}>
        Đóng bình luận
      </button>
      <WriteNote note={note} />
    </form>
  );
}
