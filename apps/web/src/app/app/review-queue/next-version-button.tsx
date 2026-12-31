'use client';

import { reviewErrorText } from '../../../lib/review-queue';
import { useWrite, WriteNote } from '../change-requests/use-write';
import { AskFirst } from './ask-first';

const WHAT_HAPPENS =
  'Cả phiên live được tính lại. Bình luận nào hệ thống chưa xử lý thì được xử lý, còn bình luận đang chờ người đọc thì vẫn chờ. Hàng trong kho được chia lại cho các đơn nháp, ai bình luận trước được trước, nên một đơn nháp có thể mất hàng đang giữ. Sau đó phiên bản mới phải được duyệt như bình thường.';

/** Makes the next version of a livestream, for the orders that wait. */
export function NextVersionButton({ livestreamId, title }: { livestreamId: string; title: string }) {
  const { busy, note, send } = useWrite('next-version', livestreamId, reviewErrorText);
  return (
    <>
      <AskFirst label="Tạo phiên bản mới" name={`Tạo phiên bản mới cho ${title}`} question={WHAT_HAPPENS} yes="Tạo phiên bản" busy={busy} onYes={() => void send({}, { done: 'Đang tạo phiên bản mới.' })} />
      <WriteNote note={note} />
    </>
  );
}
