import Link from 'next/link';
import type { ReactNode } from 'react';
import { formatVnd, label, PAYMENT_STATUS_LABEL, vnTime } from '../../../lib/format';
import { orderCode, ORDER_STATUS_LABEL } from '../../../lib/holds';
import { WITHOUT_ADDRESS_HREF, type ListedOrder } from '../../../lib/order-edit';
import { firstPageHref, nextPageHref, orderListQuery } from '../../../lib/reconciliation-lists';
import { api, type Me } from '../../../lib/session';
import { BuyerSearch } from './buyer-search';
import { whatLacks, WorklistTable } from './worklist-table';

type PlainOrder = Omit<ListedOrder, 'buyer' | 'livestream' | 'lines'> & { itemCount: number };

export const dynamic = 'force-dynamic';

const PATH = '/app/orders';

/** The orders of the shop, the newest first. For those who may see buyers with their names, a search for them, and a list of the orders without an address. */
export default async function OrdersPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const me = await api<Me>('/api/v1/me');
  const may = (permission: string) => me.status === 200 && me.body.permissions.includes(permission);
  const named = may('customers.manage');
  const query = orderListQuery(await searchParams, named);
  const res = await api<{ items: unknown[]; nextCursor: string | null }>(`${named ? '/api/v1/order-worklist' : '/api/v1/orders'}?${query.toString()}`);
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem đơn hàng.</p>;
  if (res.status !== 200) return <p role="alert">Không tải được dữ liệu (mã {res.status}).</p>;
  const { items, nextCursor } = res.body;
  const next = nextPageHref(PATH, query, nextCursor);
  const withoutAddress = query.has('missing');
  const pages = (
    <nav aria-label="Phân trang" data-testid="order-pages">
      {query.has('cursor') && <Link href={firstPageHref(PATH, query)}>« Trang đầu</Link>} {next && <Link href={next}>Trang sau »</Link>}
    </nav>
  );
  const none = query.has('cursor') ? 'Trang này không còn đơn nào.' : withoutAddress ? 'Không có đơn nào thiếu địa chỉ.' : 'Chưa có đơn hàng.';
  const list = (table: ReactNode) => (items.length === 0 ? <p data-testid="orders-empty">{none}</p> : table);
  return (
    <>
      <h1>Đơn hàng</h1>
      {named ? (
        <BuyerSearch mayEdit={may('orders.manage')}>
          <p className="filters" data-testid="order-lists">
            {[
              { href: PATH, text: 'Tất cả', here: !withoutAddress },
              { href: WITHOUT_ADDRESS_HREF, text: 'Thiếu địa chỉ', here: withoutAddress },
            ].map(({ href, text, here }) => (
              <Link key={href} href={href} className={here ? 'badge active' : 'badge'} aria-current={here ? 'page' : undefined}>
                {text}
              </Link>
            ))}
          </p>
          {withoutAddress && <p className="muted">Đơn của các phiên live, chưa huỷ và chưa có địa chỉ giao. Mới nhất trước.</p>}
          {list(<WorklistTable orders={items as ListedOrder[]} mayEdit={may('orders.manage')} />)}
          {pages}
        </BuyerSearch>
      ) : (
        <>
          {list(<PlainTable orders={items as PlainOrder[]} />)}
          {pages}
        </>
      )}
    </>
  );
}

/** Without anything about buyers, for finance reviewers, auditors and shop managers. */
function PlainTable({ orders }: { orders: PlainOrder[] }) {
  return (
    <div className="table-wrap">
      <table data-testid="orders-table">
        <thead>
          <tr>
            <th>Đơn</th>
            <th>Trạng thái</th>
            <th>Thanh toán</th>
            <th>Tiền thu khi giao (COD)</th>
            <th>Số dòng</th>
            <th>Còn thiếu</th>
            <th>Tạo lúc</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id}>
              <td>
                <Link href={`/app/orders/${o.id}`} title={o.id}>
                  <code>{orderCode(o.id)}</code>
                </Link>
              </td>
              <td>
                <span className="badge">{label(ORDER_STATUS_LABEL, o.status)}</span>
              </td>
              <td>{label(PAYMENT_STATUS_LABEL, o.financial.paymentStatus)}</td>
              <td>{formatVnd(o.financial.finalCod)}</td>
              <td>{o.itemCount}</td>
              <td>{whatLacks(o)}</td>
              <td>{vnTime(o.createdAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
