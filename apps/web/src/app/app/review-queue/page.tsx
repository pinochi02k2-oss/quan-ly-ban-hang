import Link from 'next/link';
import { vnTime } from '../../../lib/format';
import { firstPageHref, nextPageHref, REVIEW_LIST_LABEL, reviewListQuery } from '../../../lib/reconciliation-lists';
import { closesInList, outcomeText, reasonsText, type ListedReview, type WaitingLivestream } from '../../../lib/review-queue';
import { api, type Me } from '../../../lib/session';
import { DismissButton } from './dismiss-button';
import { WaitingOrders } from './waiting-orders';

export const dynamic = 'force-dynamic';

const PATH = '/app/review-queue';
const EMPTY: Readonly<Record<string, string>> = {
  OPEN: 'Không có bình luận nào đang chờ.',
  RESOLVED: 'Chưa có bình luận nào được lên đơn bằng tay.',
  DISMISSED: 'Chưa có bình luận nào được đóng.',
};

/** The comments that LSC could not turn into an order line by itself, and the orders that wait for a next version. */
export default async function ReviewQueuePage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = reviewListQuery(await searchParams);
  const [res, waiting, me] = await Promise.all([
    api<{ items: ListedReview[]; nextCursor: string | null }>(`/api/v1/review-queue?${query.toString()}`),
    api<{ items: WaitingLivestream[] }>('/api/v1/waiting-orders'),
    api<Me>('/api/v1/me'),
  ]);
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xử lý bình luận.</p>;
  if (res.status !== 200) return <p role="alert">Không tải được dữ liệu (mã {res.status}).</p>;
  const status = query.get('status')!;
  const next = nextPageHref(PATH, query, res.body.nextCursor);
  const may = (permission: string) => me.status === 200 && me.body.permissions.includes(permission);
  return (
    <>
      <h1>Bình luận chờ xử lý</h1>
      <p className="muted">Hệ thống không tự lên đơn được cho những bình luận này, nên cần một người đọc. {status === 'OPEN' ? 'Cũ nhất trước.' : 'Xử lý gần đây nhất trước.'}</p>
      <WaitingOrders answer={waiting} mayMake={may('batches.generate')} linkToVersions={may('batches.read')} />
      <p className="filters" data-testid="review-lists">
        {Object.entries(REVIEW_LIST_LABEL).map(([key, text]) => (
          <Link key={key} href={`${PATH}?status=${key}`} className={key === status ? 'badge active' : 'badge'} aria-current={key === status ? 'page' : undefined}>
            {text}
          </Link>
        ))}
      </p>
      {res.body.items.length === 0 ? (
        <p data-testid="reviews-empty">{EMPTY[status]}</p>
      ) : (
        <div className="table-wrap">
          <table data-testid="reviews">
            <thead>
              <tr>
                <th>Bình luận</th>
                <th>Phiên live</th>
                <th>{status === 'OPEN' ? 'Vì sao chờ' : 'Kết quả'}</th>
                <th>{status === 'OPEN' ? 'Khách viết lúc' : 'Xử lý lúc'}</th>
                {status === 'OPEN' && <th>Không lên đơn</th>}
              </tr>
            </thead>
            <tbody>
              {res.body.items.map((r) => (
                <tr key={r.id} data-testid={`review-${r.id}`}>
                  <td>
                    <Link href={`${PATH}/item?id=${r.id}`}>{r.comment.rawText || 'Mở bình luận'}</Link>
                    <div className="muted">{r.comment.authorName}</div>
                  </td>
                  <td>{r.livestream.title}</td>
                  <td>
                    {r.outcome ? outcomeText(r.outcome) : reasonsText(r.reasons)}
                    {r.outcome?.orderId && (
                      <div>
                        <Link href={`/app/orders/${r.outcome.orderId}`}>Mở đơn</Link>
                      </div>
                    )}
                  </td>
                  <td>{vnTime(r.resolvedAt ?? r.comment.orderKey)}</td>
                  {status === 'OPEN' && (
                    <td>{closesInList(r) ? <DismissButton reviewId={r.id} editSeq={r.comment.editSeq} author={r.comment.authorName} /> : <Link href={`${PATH}/item?id=${r.id}`}>Xem đơn trước khi đóng</Link>}</td>
                  )}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Phân trang" data-testid="review-pages">
        {query.has('cursor') && <Link href={firstPageHref(PATH, query)}>« Trang đầu</Link>} {next && <Link href={next}>Trang sau »</Link>}
      </nav>
    </>
  );
}
