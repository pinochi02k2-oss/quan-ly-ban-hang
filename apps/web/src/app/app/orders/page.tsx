import Link from 'next/link';
import { formatVnd, label, PAYMENT_STATUS_LABEL, vnTime } from '../../../lib/format';
import { ORDER_STATUS_LABEL, shortId } from '../../../lib/holds';
import { api } from '../../../lib/session';

interface OrdersBody {
  items: { id: string; status: string; itemCount: number; createdAt: string; financial: { finalCod: string; paymentStatus: string; blocksSubmission: boolean } }[];
}

export const dynamic = 'force-dynamic';

/** Orders of the shop, newest first as the API returns them. The list carries no personal data (the API guarantees it). */
export default async function OrdersPage() {
  const res = await api<OrdersBody>('/api/v1/orders');
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem đơn hàng.</p>;
  if (res.status !== 200) return <p role="alert">Không tải được dữ liệu (mã {res.status}).</p>;
  return (
    <>
      <h1>Đơn hàng</h1>
      {res.body.items.length === 0 ? (
        <p data-testid="orders-empty">Chưa có đơn hàng.</p>
      ) : (
        <div className="table-wrap">
          <table data-testid="orders-table">
            <thead>
              <tr>
                <th>Đơn</th>
                <th>Trạng thái</th>
                <th>Thanh toán</th>
                <th>COD cuối</th>
                <th>Số dòng</th>
                <th>Tạo lúc</th>
              </tr>
            </thead>
            <tbody>
              {res.body.items.map((o) => (
                <tr key={o.id}>
                  <td>
                    <Link href={`/app/orders/${o.id}`} title={o.id}>
                      <code>{shortId(o.id)}</code>
                    </Link>
                  </td>
                  <td>
                    <span className="badge">{label(ORDER_STATUS_LABEL, o.status)}</span>
                  </td>
                  <td>{label(PAYMENT_STATUS_LABEL, o.financial.paymentStatus)}</td>
                  <td>{formatVnd(o.financial.finalCod)}</td>
                  <td>{o.itemCount}</td>
                  <td>{vnTime(o.createdAt)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
    </>
  );
}
