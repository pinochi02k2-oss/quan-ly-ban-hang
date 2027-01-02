'use client';

import type { Livestream } from '../../../lib/livestreams';
import { WriteNote } from '../change-requests/use-write';
import { useGoodsWrite } from '../goods/use-goods-write';
import { AskFirst } from '../review-queue/ask-first';

/** Starts a livestream, or ends it. Neither can be undone. */
export function StartEnd({ livestream: { id, status }, codes }: { livestream: Pick<Livestream, 'id' | 'status'>; codes: number }) {
  const { busy, note, send } = useGoodsWrite('start-livestream', id);
  const start = () => void send({}, { done: 'Phiên live đã bắt đầu.' });
  return (
    <div className="card" data-testid="start-end">
      {status === 'SCHEDULED' && codes > 0 && (
        <button type="button" disabled={busy} onClick={start}>
          Bắt đầu phiên live
        </button>
      )}
      {status === 'SCHEDULED' && codes === 0 && (
        <AskFirst label="Bắt đầu phiên live" question="Chưa có mã live nào. Nếu bắt đầu bây giờ, mọi bình luận đặt hàng đều phải chờ người xử lý cho tới khi có mã. Vẫn bắt đầu?" yes="Vẫn bắt đầu" busy={busy} onYes={start} />
      )}
      {status === 'LIVE' && (
        <AskFirst
          label="Kết thúc phiên live"
          question="Kết thúc phiên live? Hệ thống sẽ chia hàng trong kho cho các đơn, tạo phiên bản đơn và gửi đi chờ duyệt. Sau đó không nhập thêm bình luận và không mở lại được."
          yes="Kết thúc"
          busy={busy}
          onYes={() => void send({}, { done: 'Phiên live đã kết thúc.', name: 'end-livestream' })}
        />
      )}
      <WriteNote note={note} />
    </div>
  );
}
