import { formatVnd, label, vnTime } from '../../../lib/format';
import { api } from '../../../lib/session';

interface ShipmentsBody {
  items: { id: string; waybill: string; carrierCode: string; status: string; codAmount: string; lastEventAt: string | null; isSimulated: boolean; createdAt: string }[];
}
interface ExceptionsBody {
  items: { id: string; waybill: string; kind: string; detail: Record<string, unknown>; createdAt: string }[];
}

export const dynamic = 'force-dynamic';

const SHIPMENT_STATUS_LABEL: Readonly<Record<string, string>> = {
  CREATED: 'Đã tạo vận đơn',
  PICKUP_PENDING: 'Chờ lấy hàng',
  PICKED_UP: 'Đã lấy hàng',
  IN_TRANSIT: 'Đang vận chuyển',
  AT_DELIVERY_HUB: 'Tại kho giao',
  OUT_FOR_DELIVERY: 'Đang giao',
  DELIVERED: 'Đã giao',
  DELIVERY_FAILED: 'Giao thất bại',
  RETURNING: 'Đang hoàn',
  RETURNED: 'Đã hoàn',
  CANCELLED: 'Đã huỷ',
};
const EXCEPTION_LABEL: Readonly<Record<string, string>> = {
  INVALID_TRANSITION: 'Trạng thái bất thường',
  UNKNOWN_CARRIER_STATUS: 'Trạng thái lạ từ hãng',
  CARRIER_COD_MISMATCH: 'COD của hãng khác COD đã duyệt',
  POST_SUBMISSION_FINANCIAL_CHANGE: 'Tiền thay đổi sau khi đã gửi hãng',
  // ADR-016 K-7: a parcel that is not the kept late waybill moved; a person decides what to do with it.
  SECONDARY_SHIPMENT_MOVED: 'Kiện phụ (không phải vận đơn được giữ) đổi trạng thái',
  // ADR-016 11.E-B4: somebody recorded that the parcel was cancelled, but the carrier has it.
  MOVED_AFTER_CANCELLATION: 'Kiện đã ghi là huỷ nhưng hãng vẫn báo đang đi',
};

/** Shipments and the exceptions that need a person (FR-TRK-1/2). Read-only here; the API owns every rule. */
export default async function ShipmentsPage() {
  const [list, open] = await Promise.all([api<ShipmentsBody>('/api/v1/shipments'), api<ExceptionsBody>('/api/v1/shipment-exceptions?status=OPEN')]);
  if (list.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem vận chuyển.</p>;
  if (list.status !== 200 || open.status !== 200) return <p role="alert">Không tải được dữ liệu.</p>;
  return (
    <>
      <h1>Vận chuyển</h1>
      <h2>Cần xử lý ({open.body.items.length})</h2>
      {open.body.items.length === 0 ? (
        <p data-testid="exceptions-empty">Không có ngoại lệ nào đang mở.</p>
      ) : (
        <ul className="notifications" data-testid="exceptions">
          {open.body.items.map((x) => (
            <li key={x.id} className="unread">
              <strong>{label(EXCEPTION_LABEL, x.kind)}</strong> · <code>{x.waybill}</code> · <span className="muted">{vnTime(x.createdAt)}</span>
            </li>
          ))}
        </ul>
      )}
      <h2>Vận đơn</h2>
      <div className="table-wrap">
        <table data-testid="shipments-table">
          <thead>
            <tr>
              <th>Vận đơn</th>
              <th>Hãng</th>
              <th>Trạng thái</th>
              <th>COD</th>
              <th>Cập nhật</th>
            </tr>
          </thead>
          <tbody>
            {list.body.items.map((s) => (
              <tr key={s.id}>
                <td>
                  <code>{s.waybill}</code>
                  {s.isSimulated && <span className="badge">mô phỏng</span>}
                </td>
                <td>{s.carrierCode}</td>
                <td>
                  <span className="badge">{label(SHIPMENT_STATUS_LABEL, s.status)}</span>
                </td>
                <td>{formatVnd(s.codAmount)}</td>
                <td>{vnTime(s.lastEventAt ?? s.createdAt)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
