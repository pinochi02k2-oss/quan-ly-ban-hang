import Link from 'next/link';
import { carrierCodeText } from '../../../lib/carrier-words';
import { label, vnTime } from '../../../lib/format';
import { orderCode, shortId } from '../../../lib/holds';
import { AWAITING_STATUS_LABEL, AWAITING_STATUSES, awaitingListQuery, CARRIER_CODES, firstPageHref, nextPageHref } from '../../../lib/reconciliation-lists';
import { api } from '../../../lib/session';

interface AwaitingBody {
  items: {
    resultId: string;
    orderId: string;
    batchId: string;
    carrierCode: string;
    status: string;
    clientOrderCode: string;
    isSimulated: boolean;
    createdAt: string;
    openRequest: { id: string; reason: string } | null;
    awaitingIndependentResolver: boolean;
  }[];
  nextCursor: string | null;
}

export const dynamic = 'force-dynamic';

const PATH = '/app/carrier-reconciliation';

/**
 * Carrier rows awaiting reconciliation, oldest first (Phase 11 follow-up). The API checks `shipments.dispatch`, filters and
 * pages; each row links to its batch, where the request and the resolution forms are.
 */
export default async function CarrierReconciliationPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = awaitingListQuery(await searchParams);
  const res = await api<AwaitingBody>(`/api/v1/carrier-results/awaiting-reconciliation?${query.toString()}`);
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem kết quả gửi hãng.</p>;
  if (res.status !== 200) return <p role="alert">Không tải được dữ liệu (mã {res.status}).</p>;
  const next = nextPageHref(PATH, query, res.body.nextCursor);
  return (
    <>
      <h1>Kết quả gửi hãng chờ đối soát</h1>
      <form method="get" action={PATH} className="filters" data-testid="awaiting-filter">
        <label>
          Trạng thái{' '}
          <select name="status" defaultValue={query.get('status') ?? ''}>
            <option value="">Tất cả</option>
            {AWAITING_STATUSES.map((s) => (
              <option key={s} value={s}>
                {label(AWAITING_STATUS_LABEL, s)}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Hãng{' '}
          <select name="carrierCode" defaultValue={query.get('carrierCode') ?? ''}>
            <option value="">Tất cả</option>
            {CARRIER_CODES.map((c) => (
              <option key={c} value={c}>
                {c}
              </option>
            ))}
          </select>
        </label>{' '}
        <label>
          Yêu cầu đối soát{' '}
          <select name="hasOpenRequest" defaultValue={query.get('hasOpenRequest') ?? ''}>
            <option value="">Tất cả</option>
            <option value="true">Đang mở</option>
            <option value="false">Chưa có</option>
          </select>
        </label>{' '}
        <label>
          Người giải quyết độc lập{' '}
          <select name="awaitingIndependentResolver" defaultValue={query.get('awaitingIndependentResolver') ?? ''}>
            <option value="">Tất cả</option>
            <option value="true">Chưa có ai</option>
            <option value="false">Đã có</option>
          </select>
        </label>{' '}
        <button type="submit">Lọc</button>
      </form>
      <p className="muted">Cũ nhất trước (theo lúc tạo dòng gửi hãng).</p>
      {res.body.items.length === 0 ? (
        <p data-testid="awaiting-empty">Không có dòng nào chờ đối soát.</p>
      ) : (
        <div className="table-wrap">
          <table data-testid="awaiting-table">
            <thead>
              <tr>
                <th>Mã gửi hãng</th>
                <th>Hãng</th>
                <th>Trạng thái</th>
                <th>Yêu cầu đối soát</th>
                <th>Đơn</th>
                <th>Lô</th>
                <th>Tạo lúc</th>
              </tr>
            </thead>
            <tbody>
              {res.body.items.map((r) => (
                <tr key={r.resultId}>
                  <td>
                    <code title={r.resultId}>{r.clientOrderCode}</code>
                    {r.isSimulated && <span className="muted"> (mô phỏng)</span>}
                  </td>
                  <td>{r.carrierCode}</td>
                  <td>
                    <span className="badge">{label(AWAITING_STATUS_LABEL, r.status)}</span>
                    {r.awaitingIndependentResolver && (
                      <span className="badge blocked" data-testid="awaiting-resolver">
                        Chờ người giải quyết độc lập
                      </span>
                    )}
                  </td>
                  <td>{r.openRequest ? carrierCodeText(r.openRequest.reason) : '—'}</td>
                  <td>
                    <Link href={`/app/orders/${r.orderId}`} title={r.orderId}>
                      <code>{orderCode(r.orderId)}</code>
                    </Link>
                  </td>
                  <td>
                    <Link href={`/app/batches/${r.batchId}`} title={r.batchId}>
                      <code>{shortId(r.batchId)}</code>
                    </Link>
                  </td>
                  <td>{vnTime(r.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      <nav aria-label="Phân trang" data-testid="awaiting-pages">
        {query.has('cursor') && <Link href={firstPageHref(PATH, query)}>« Trang đầu</Link>} {next && <Link href={next}>Trang sau »</Link>}
      </nav>
    </>
  );
}
