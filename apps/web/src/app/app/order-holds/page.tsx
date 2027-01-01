import Link from 'next/link';
import { vnTime } from '../../../lib/format';
import { holdSummary, orderCode } from '../../../lib/holds';
import { firstPageHref, holdListQuery, nextPageHref } from '../../../lib/reconciliation-lists';
import { api } from '../../../lib/session';

interface HoldsBody {
  items: { holdId: string; orderId: string; state: string; caseNo: number; openedAt: string; resolvedAt: string | null; eventsInCase: number; lastEventAt: string | null }[];
  nextCursor: string | null;
}

export const dynamic = 'force-dynamic';

const PATH = '/app/order-holds';

/**
 * The order holds of the shop, oldest first (Phase 11 follow-up). The API checks `shipments.reconciliation.read_evidence`
 * and returns no reason, event detail or evidence: those are on the order page, which each row links to.
 */
export default async function OrderHoldsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = holdListQuery(await searchParams);
  const res = await api<HoldsBody>(`/api/v1/order-holds?${query.toString()}`);
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem hold của đơn.</p>;
  if (res.status !== 200) return <p role="alert">Không tải được dữ liệu (mã {res.status}).</p>;
  const state = query.get('state');
  const next = nextPageHref(PATH, query, res.body.nextCursor);
  return (
    <>
      <h1>Hold đơn</h1>
      <p data-testid="hold-filter">
        {state === 'OPEN' ? <strong>Đang giữ đơn</strong> : <Link href={`${PATH}?state=OPEN`}>Đang giữ đơn</Link>} ·{' '}
        {state === 'RESOLVED' ? <strong>Đã giải quyết</strong> : <Link href={`${PATH}?state=RESOLVED`}>Đã giải quyết</Link>}
      </p>
      <p className="muted">Cũ nhất trước (theo lúc mở ca hiện tại).</p>
      {res.body.items.length === 0 ? (
        <p data-testid="holds-empty">Không có hold nào.</p>
      ) : (
        <div className="table-wrap">
          <table data-testid="holds-table">
            <thead>
              <tr>
                <th>Đơn</th>
                <th>Trạng thái</th>
                <th>Mở lúc</th>
                <th>Sự kiện trong ca</th>
                <th>Sự kiện cuối</th>
                <th>Giải quyết lúc</th>
              </tr>
            </thead>
            <tbody>
              {res.body.items.map((h) => (
                <tr key={h.holdId}>
                  <td>
                    <Link href={`/app/orders/${h.orderId}`} title={h.orderId}>
                      <code>{orderCode(h.orderId)}</code>
                    </Link>
                  </td>
                  <td>
                    <span className={h.state === 'OPEN' ? 'badge blocked' : 'badge'}>{holdSummary(h.state, h.caseNo)}</span>
                  </td>
                  <td>{vnTime(h.openedAt)}</td>
                  <td>{h.eventsInCase}</td>
                  <td>{h.lastEventAt ? vnTime(h.lastEventAt) : '—'}</td>
                  <td>{h.resolvedAt ? vnTime(h.resolvedAt) : '—'}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Phân trang" data-testid="holds-pages">
        {query.has('cursor') && <Link href={firstPageHref(PATH, query)}>« Trang đầu</Link>} {next && <Link href={next}>Trang sau »</Link>}
      </nav>
    </>
  );
}
