import Link from 'next/link';
import { COD_EXCEPTION_LABEL, COD_LIST_LABEL, codListQuery, codText, remittanceText, type CodException } from '../../../lib/cod-exceptions';
import { label, PAYMENT_STATUS_LABEL, vnTime } from '../../../lib/format';
import { orderCode } from '../../../lib/holds';
import { firstPageHref, nextPageHref } from '../../../lib/reconciliation-lists';
import { api, type Me } from '../../../lib/session';
import { ClosingForm } from './closing-form';

export const dynamic = 'force-dynamic';

const PATH = '/app/cod-exceptions';

interface ReviewsBody {
  items: { orderId: string; paymentStatus: string }[];
  more: boolean;
}

const OrderLink = ({ id }: { id: string }) => (
  <Link href={`/app/orders/${id}`} title={id}>
    <code>{orderCode(id)}</code>
  </Link>
);

/**
 * Orders at a carrier whose money needs a person (Phase 13, step 13.F): a COD that changed after sending, a carrier that accepted another COD, a
 * difference in a remittance. The API computes the COD, opens them, and opens one again when the COD changes after it was closed.
 */
export default async function CodExceptionsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = codListQuery(await searchParams);
  const open = query.get('status') === 'OPEN';
  const [list, me, reviews] = await Promise.all([
    api<{ items: CodException[]; nextCursor: string | null }>(`/api/v1/cod-exceptions?${query.toString()}`),
    api<Me>('/api/v1/me'),
    open ? api<ReviewsBody>('/api/v1/cod-exceptions/payment-reviews') : null,
  ]);
  if (list.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem vận chuyển.</p>;
  if (list.status !== 200) return <p role="alert">Không tải được dữ liệu (mã {list.status}).</p>;
  const mayClose = me.status === 200 && me.body.permissions.includes('shipments.dispatch');
  const next = nextPageHref(PATH, query, list.body.nextCursor);
  return (
    <>
      <h1>COD cần xử lý với hãng</h1>
      <p data-testid="cod-filter">
        {Object.entries(COD_LIST_LABEL).map(([status, text], n) => (
          <span key={status}>
            {n > 0 && ' · '}
            {query.get('status') === status ? <strong>{text}</strong> : <Link href={`${PATH}?status=${status}`}>{text}</Link>}
          </span>
        ))}
      </p>
      {list.body.items.length === 0 ? (
        <p data-testid="cod-empty">{open ? 'Không có đơn nào đang mở.' : 'Chưa có việc nào được đóng.'}</p>
      ) : (
        <ul className="notifications" data-testid="cod-exceptions">
          {list.body.items.map((x) => (
            <li key={x.id} className={open ? 'unread' : undefined}>
              <strong>{label(COD_EXCEPTION_LABEL, x.kind)}</strong> · Đơn <OrderLink id={x.orderId} /> · {x.carrierCode} {x.waybill ? <code>{x.waybill}</code> : <span className="muted">chưa có vận đơn</span>} ·{' '}
              <span className="muted">{vnTime(x.openedAt)}</span>
              <p data-testid="cod-amounts">
                {open && (
                  <>
                    COD của đơn bây giờ: <strong>{codText(x.liveCod, 'không tính được')}</strong> ·{' '}
                  </>
                )}
                Đã gửi hãng: {codText(x.codSent, '—')} · Hãng nhận: {codText(x.codAccepted, 'chưa rõ')}
                {remittanceText(x.detail) && <> · {remittanceText(x.detail)}</>}
              </p>
              {x.closing && (
                <p className="muted" data-testid="cod-closing">
                  Đóng lúc {vnTime(x.closing.closedAt)}, khi COD của đơn là {codText(x.closing.liveCod, 'không tính được')}: {x.closing.reason}
                  {x.closing.hasEvidence && mayClose && (
                    <>
                      {' '}
                      · <a href={`/bff/cod-evidence?id=${x.id}`}>Tải bằng chứng</a>
                    </>
                  )}
                </p>
              )}
              {open && mayClose && <ClosingForm id={x.id} liveCod={x.liveCod} />}
            </li>
          ))}
        </ul>
      )}
      <nav aria-label="Phân trang" data-testid="cod-pages">
        {query.has('cursor') && <Link href={firstPageHref(PATH, query)}>« Trang đầu</Link>} {next && <Link href={next}>Trang sau »</Link>}
      </nav>
      {reviews && reviews.status !== 200 && <p role="alert">Không tải được danh sách đơn có thanh toán cần kiểm tra (mã {reviews.status}).</p>}
      {reviews?.status === 200 && reviews.body.items.length > 0 && (
        <section data-testid="payment-reviews">
          <h2>Thanh toán cần kiểm tra, hàng đã ở hãng</h2>
          <p>COD của các đơn này chưa đổi, nhưng như vậy không có nghĩa là được giao tiếp. Hãy kiểm tra thanh toán trước.</p>
          <ul>
            {reviews.body.items.map((r) => (
              <li key={r.orderId}>
                Đơn <OrderLink id={r.orderId} /> · {label(PAYMENT_STATUS_LABEL, r.paymentStatus)}
              </li>
            ))}
          </ul>
          {reviews.body.more && <p className="muted">Còn nữa: chỉ hiện {reviews.body.items.length} đơn đầu.</p>}
        </section>
      )}
    </>
  );
}
