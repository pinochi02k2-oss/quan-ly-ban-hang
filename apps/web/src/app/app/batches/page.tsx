import Link from 'next/link';
import { label, VERSION_STATUS_LABEL, vnTime } from '../../../lib/format';
import type { WaitingLivestream } from '../../../lib/review-queue';
import { api, type Me } from '../../../lib/session';
import { WaitingOrders } from '../review-queue/waiting-orders';

interface InboxBody {
  items: { id: string; livestreamTitle: string; createdAt: string; versionNo: number | null; versionStatus: string | null; orderCount: number | null }[];
}

export const dynamic = 'force-dynamic';

const FILTERS = [
  { key: '', text: 'Tất cả' },
  { key: 'PENDING_APPROVAL', text: 'Chờ duyệt' },
  { key: 'APPROVED,PARTIALLY_APPROVED', text: 'Đã duyệt' },
  { key: 'REJECTED', text: 'Bị từ chối' },
];

/** Approval inbox (ORDER_APPROVAL §8): one row per export batch with its current version's status. Above it, the orders that wait for a next version. */
export default async function BatchesPage({ searchParams }: { searchParams: Promise<{ status?: string }> }) {
  const { status } = await searchParams;
  const filter = FILTERS.some((f) => f.key === status) ? (status ?? '') : '';
  const [res, waiting, me] = await Promise.all([
    api<InboxBody>(filter ? `/api/v1/export-batches?status=${filter}` : '/api/v1/export-batches'),
    api<{ items: WaitingLivestream[] }>('/api/v1/waiting-orders'),
    api<Me>('/api/v1/me'),
  ]);
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem lô xuất đơn.</p>;
  if (res.status !== 200) return <p role="alert">Không tải được dữ liệu (mã {res.status}).</p>;
  return (
    <>
      <h1>Duyệt đơn xuất</h1>
      <WaitingOrders answer={waiting} mayMake={me.status === 200 && me.body.permissions.includes('batches.generate')} />
      <p className="filters">
        {FILTERS.map((f) => (
          <Link key={f.key || 'all'} href={f.key ? `/app/batches?status=${f.key}` : '/app/batches'} className={`badge${f.key === filter ? ' active' : ''}`}>
            {f.text}
          </Link>
        ))}
      </p>
      {res.body.items.length === 0 ? (
        <p data-testid="batches-empty">Chưa có lô nào.</p>
      ) : (
        <div className="table-wrap">
          <table data-testid="batches-table">
            <thead>
              <tr>
                <th>Livestream</th>
                <th>Tạo lúc</th>
                <th>Phiên bản</th>
                <th>Số đơn</th>
                <th>Trạng thái</th>
              </tr>
            </thead>
            <tbody>
              {res.body.items.map((b) => (
                <tr key={b.id}>
                  <td>
                    <Link href={`/app/batches/${b.id}`}>{b.livestreamTitle}</Link>
                  </td>
                  <td>{vnTime(b.createdAt)}</td>
                  <td>{b.versionNo === null ? '—' : `v${b.versionNo}`}</td>
                  <td>{b.orderCount ?? '—'}</td>
                  <td>
                    <span className={`badge status-${(b.versionStatus ?? 'none').toLowerCase()}`}>{label(VERSION_STATUS_LABEL, b.versionStatus)}</span>
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
