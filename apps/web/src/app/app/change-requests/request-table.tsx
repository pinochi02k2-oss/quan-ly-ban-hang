import Link from 'next/link';
import { label, vnTime } from '../../../lib/format';
import { orderCode } from '../../../lib/holds';
import { KIND_LABEL, PART_LABEL, statusLabel, WAITS_FOR_LABEL, type RequestSummary } from '../../../lib/order-changes';

/** Requests, one per line, without anything about the buyer. The page of an order leaves the order out. */
export function RequestTable({ items, ofOrder = false }: { items: RequestSummary[]; ofOrder?: boolean }) {
  return (
    <div className="table-wrap">
      <table data-testid="change-requests">
        <thead>
          <tr>
            <th>Yêu cầu</th>
            {!ofOrder && <th>Đơn</th>}
            <th>Trạng thái</th>
            <th>Việc tiếp theo</th>
            <th>Vận đơn</th>
            <th>Tạo lúc</th>
          </tr>
        </thead>
        <tbody>
          {items.map((r) => (
            <tr key={r.id}>
              <td>
                <Link href={`/app/change-requests/${r.id}`}>{KIND_LABEL[r.kind]}</Link>
                {r.kind === 'CHANGE' && <div className="muted">{[...r.parts, ...r.undoParts].map((p) => PART_LABEL[p]).join(', ')}</div>}
              </td>
              {!ofOrder && (
                <td>
                  <Link href={`/app/orders/${r.orderId}`} title={r.orderId}>
                    <code>{orderCode(r.orderId)}</code>
                  </Link>
                </td>
              )}
              <td>
                <span className="badge">{statusLabel(r.kind, r.status)}</span>
              </td>
              <td>{label(WAITS_FOR_LABEL, r.waitsFor)}</td>
              <td>
                {r.parcel.carrierCode} {r.parcel.waybill ?? '—'}
              </td>
              <td>{vnTime(r.requestedAt)}</td>
            </tr>
          ))}
        </tbody>
      </table>
    </div>
  );
}
