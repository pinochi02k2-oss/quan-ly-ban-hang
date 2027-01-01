import Link from 'next/link';
import { formatVnd, label, PAYMENT_STATUS_LABEL, vnTime } from '../../../lib/format';
import { orderCode, ORDER_STATUS_LABEL } from '../../../lib/holds';
import { editHref, listedLineText, PLATFORM_LABEL, type ListedOrder } from '../../../lib/order-edit';
import { lacksText } from '../../../lib/review-queue';

/** Orders with the names of their buyers. A buyer who calls may have another name than on the platform: what they bought finds the order. */
export function WorklistTable({ orders, mayEdit }: { orders: ListedOrder[]; mayEdit: boolean }) {
  return (
    <div className="table-wrap">
      <table data-testid="orders-table">
        <thead>
          <tr>
            <th>Khách</th>
            <th>Hàng</th>
            <th>Tiền thu khi giao (COD)</th>
            <th>Trạng thái</th>
            <th>Còn thiếu</th>
            <th>Phiên live</th>
          </tr>
        </thead>
        <tbody>
          {orders.map((o) => (
            <tr key={o.id} data-testid={`order-${o.id}`}>
              <td>
                <Link href={`/app/orders/${o.id}`} aria-label={`${o.buyer.name}, đơn ${orderCode(o.id)}`}>
                  {o.buyer.name}
                </Link>{' '}
                <span className="muted">{o.buyer.platforms.map((p) => label(PLATFORM_LABEL, p)).join(', ')}</span>
                <div className="muted">
                  <code>{orderCode(o.id)}</code>
                </div>
                {mayEdit && o.status !== 'CANCELLED' && <EditLink order={o} />}
              </td>
              <td>
                {o.lines.map((l, n) => (
                  <div key={n}>{listedLineText(l)}</div>
                ))}
              </td>
              <td>{formatVnd(o.financial.finalCod)}</td>
              <td>
                <span className="badge">{label(ORDER_STATUS_LABEL, o.status)}</span>
                <div className="muted">{label(PAYMENT_STATUS_LABEL, o.financial.paymentStatus)}</div>
              </td>
              <td>{whatLacks(o)}</td>
              <td>
                {o.livestream?.title ?? 'Không thuộc phiên live nào'}
                <div className="muted">{vnTime(o.createdAt)}</div>
              </td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}

function EditLink({ order: { id, buyer, warnings } }: { order: ListedOrder }) {
  const what = warnings.includes('ADDRESS_MISSING') ? 'Nhập địa chỉ' : 'Sửa đơn';
  return (
    <Link href={editHref(id)} aria-label={`${what}, đơn ${orderCode(id)} của ${buyer.name}`}>
      {what} →
    </Link>
  );
}

/** What an order still lacks, for the lists. Of no interest for a cancelled one. */
export const whatLacks = (o: Pick<ListedOrder, 'status' | 'warnings' | 'financial'>): string =>
  (o.status !== 'CANCELLED' && lacksText({ refusal: null, warnings: o.warnings, blocksSubmission: o.financial.blocksSubmission })) || '—';
