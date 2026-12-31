import Link from 'next/link';
import type { RequestSummary } from '../../../lib/order-changes';
import { firstPageHref, nextPageHref, REQUEST_LIST_LABEL, requestListQuery } from '../../../lib/reconciliation-lists';
import { api } from '../../../lib/session';
import { RequestTable } from './request-table';

export const dynamic = 'force-dynamic';

const PATH = '/app/change-requests';
const EMPTY: Readonly<Record<string, string>> = {
  to_decide: 'Không có yêu cầu nào chờ duyệt.',
  on_portal: 'Không còn gì phải làm trên cổng của hãng.',
  to_finish: 'Không có đơn nào đang chờ để huỷ xong.',
};

/** The requests to change or to cancel an order that a carrier has, by what they wait for, the oldest first (step E4 of 11.E). */
export default async function ChangeRequestsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = requestListQuery(await searchParams);
  const res = await api<{ items: RequestSummary[]; nextCursor: string | null }>(`/api/v1/order-change-requests?${query.toString()}`);
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem đơn hàng.</p>;
  if (res.status !== 200) return <p role="alert">Không tải được dữ liệu (mã {res.status}).</p>;
  const list = query.get('list')!;
  const next = nextPageHref(PATH, query, res.body.nextCursor);
  return (
    <>
      <h1>Yêu cầu đổi hoặc huỷ đơn</h1>
      <p className="muted">Đơn mà hãng đang giữ chỉ đổi hoặc huỷ được bằng một yêu cầu. Muốn tạo yêu cầu thì mở đơn đó ra. Cũ nhất trước.</p>
      <p className="filters" data-testid="request-lists">
        {Object.entries(REQUEST_LIST_LABEL).map(([key, text]) => (
          <Link key={key} href={`${PATH}?list=${key}`} className={key === list ? 'badge active' : 'badge'} aria-current={key === list ? 'page' : undefined}>
            {text}
          </Link>
        ))}
      </p>
      {res.body.items.length === 0 ? <p data-testid="requests-empty">{EMPTY[list]}</p> : <RequestTable items={res.body.items} />}
      <nav aria-label="Phân trang" data-testid="request-pages">
        {query.has('cursor') && <Link href={firstPageHref(PATH, query)}>« Trang đầu</Link>} {next && <Link href={next}>Trang sau »</Link>}
      </nav>
    </>
  );
}
