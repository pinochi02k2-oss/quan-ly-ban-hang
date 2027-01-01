'use client';

import { dismissBody, reviewErrorText } from '../../../lib/review-queue';
import { useWrite, WriteNote } from '../change-requests/use-write';
import { AskFirst } from './ask-first';

/** Closes a comment in the list without goods. After the end of a livestream every comment waits, also a "thank you". */
export function DismissButton({ reviewId, editSeq, author }: { reviewId: string; editSeq: number; author: string }) {
  const { busy, note, send } = useWrite('resolve-review', reviewId, reviewErrorText);
  return (
    <>
      <AskFirst label="Đóng" name={`Đóng bình luận của ${author}`} question="Đóng bình luận này, không lên đơn?" yes="Đóng bình luận" busy={busy} onYes={() => void send(dismissBody(editSeq), { done: 'Đã đóng.' })} />
      <WriteNote note={note} />
    </>
  );
}
