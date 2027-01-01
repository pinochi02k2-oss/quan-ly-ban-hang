import Link from 'next/link';
import type { ReactNode } from 'react';
import { label, vnTime } from '../../../lib/format';
import { orderCode } from '../../../lib/holds';
import { MISSING_LABEL, nextStep, type WaitingLivestream } from '../../../lib/review-queue';
import { NextVersionButton } from './next-version-button';

const OrderLink = ({ id }: { id: string }) => (
  <Link href={`/app/orders/${id}`} title={id}>
    <code>{orderCode(id)}</code>
  </Link>
);
const more = (count: number, named: number): ReactNode => count > named && <li>và {count - named} đơn khác</li>;

/**
 * Orders that came after the sending, by livestream: those that could be sent and are in no version that still can be, and new ones that
 * cannot be sent yet. Above the comments that wait and above the versions. `answer` is what the API said; `mayMake` follows the permission,
 * and the API decides.
 */
export function WaitingOrders({ answer, mayMake, linkToVersions = false }: { answer: { status: number; body: { items: WaitingLivestream[] } }; mayMake: boolean; linkToVersions?: boolean }) {
  if (answer.status === 403) return null;
  if (answer.status !== 200) return <p role="alert">Không tải được danh sách đơn chờ phiên bản mới (mã {answer.status}).</p>;
  const { items } = answer.body;
  if (items.length === 0) return null;
  return (
    <section aria-label="Đơn chờ phiên bản mới" data-testid="waiting-orders">
      <h2>Đơn chờ phiên bản mới</h2>
      <p className="muted">Các phiên live này không còn phiên bản nào đang mở, nên những đơn dưới đây chỉ được gửi khi có phiên bản mới. Chỉ tính đơn của 60 ngày gần đây.</p>
      {items.map((w) => {
        const step = nextStep(w, mayMake);
        return (
          <div key={w.livestream.id} className="card" data-testid={`waiting-${w.livestream.id}`}>
            <h3>{w.livestream.title}</h3>
            <p className="muted">Kết thúc lúc {vnTime(w.livestream.endedAt)}</p>
            {w.ready.count > 0 && (
              <>
                <p>{w.ready.count} đơn có thể gửi:</p>
                <ul data-testid="waiting-ready">
                  {w.ready.orderIds.map((id) => (
                    <li key={id}>
                      <OrderLink id={id} />
                    </li>
                  ))}
                  {more(w.ready.count, w.ready.orderIds.length)}
                </ul>
              </>
            )}
            {w.unfinished.count > 0 && (
              <>
                <p>{w.unfinished.count} đơn mới chưa gửi được:</p>
                <ul data-testid="waiting-unfinished">
                  {w.unfinished.orders.map((o) => (
                    <li key={o.id}>
                      <OrderLink id={o.id} /> {o.missing.map((m) => label(MISSING_LABEL, m)).join(', ')}
                    </li>
                  ))}
                  {more(w.unfinished.count, w.unfinished.orders.length)}
                </ul>
              </>
            )}
            {step === 'MAKING' && (
              <p role="status">
                Phiên bản mới đang được tạo. Đợi ít giây rồi tải lại trang.{' '}
                {linkToVersions && <Link href="/app/batches">Mở trang Duyệt đơn xuất →</Link>}
              </p>
            )}
            {step === 'ASK' && <p>Nhờ chủ shop, quản trị shop, quản lý shop hoặc nhân viên xử lý đơn tạo phiên bản mới.</p>}
            {step === 'PRESS' && <NextVersionButton livestreamId={w.livestream.id} title={w.livestream.title} />}
          </div>
        );
      })}
    </section>
  );
}
