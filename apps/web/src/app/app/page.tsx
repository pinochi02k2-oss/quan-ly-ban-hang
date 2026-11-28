import { formatVnd, label, PAYMENT_STATUS_LABEL, VERSION_STATUS_LABEL } from '../../lib/format';
import { api, type Me } from '../../lib/session';

export const dynamic = 'force-dynamic';

type Counts = Record<string, number>;
interface DashboardBody {
  period: { from: string; to: string };
  live: { sessionsByStatus: Counts; comments: number; commentsByParseStatus: Counts };
  orders: { byStatus: Counts; confirmedByPaymentStatus: Counts; fullyPaid: number; codTotal: string; outstandingTotal: string; addressMissing: number };
  exports: { versionsByStatus: Counts; awaitingApproval: number };
  shipping: { carrierResultsByStatus: Counts; shipmentsByStatus: Counts; deliveredCod: string; openExceptionsByKind: Counts; remittances: { files: number; collected: string; fees: string; net: string } };
  followUps: Counts;
  ai: { openReviews: number };
  messages: Counts;
  riskWatch: { customerId: string; displayName: string; level: string; score: number; suggestions: string[] }[];
}

const ORDER_STATUS: Readonly<Record<string, string>> = { DRAFT: 'Nháp', CONFIRMED: 'Đã xác nhận', CANCELLED: 'Đã huỷ' };
const SHIPMENT_STATUS: Readonly<Record<string, string>> = {
  CREATED: 'Đã tạo vận đơn',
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
const RISK_LEVEL: Readonly<Record<string, string>> = { MEDIUM: 'Cần chú ý', HIGH: 'Rủi ro cao' };
const SUGGESTION: Readonly<Record<string, string>> = { CALL_BEFORE_SHIPPING: 'gọi trước khi giao', REQUIRE_DEPOSIT: 'yêu cầu đặt cọc' };
const sum = (c: Counts) => Object.values(c).reduce((a, b) => a + b, 0);

function CountList({ counts, labels, testId }: { counts: Counts; labels: Readonly<Record<string, string>>; testId: string }) {
  const entries = Object.entries(counts);
  if (entries.length === 0) return <p className="muted">Chưa có.</p>;
  return (
    <ul data-testid={testId}>
      {entries.map(([k, n]) => (
        <li key={k}>
          {label(labels, k)}: <strong>{n}</strong>
        </li>
      ))}
    </ul>
  );
}

/** FR-ANA-1. Every figure is the API's (counted from the shop's own tables, money as decimal strings); nothing is computed here. */
export default async function Dashboard() {
  const me = await api<Me>('/api/v1/me');
  if (me.status !== 200) return null;
  const canRead = me.body.permissions.includes('analytics.read');
  const d = canRead ? await api<DashboardBody>('/api/v1/dashboard') : null;
  return (
    <>
      <h1>Xin chào, {me.body.displayName}</h1>
      <p>
        Shop: <strong>{me.body.tenantName}</strong> · Xác thực 2 lớp: {me.body.totpEnabled ? 'đã bật' : 'chưa bật'}
      </p>
      {d && d.status === 200 ? (
        <section data-testid="dashboard">
          <h2>Tổng quan 30 ngày</h2>
          <div className="dashboard-grid">
            <div className="card">
              <h3>Livestream</h3>
              <p>
                Phiên: <strong>{sum(d.body.live.sessionsByStatus)}</strong> · Bình luận: <strong>{d.body.live.comments}</strong>
              </p>
            </div>
            <div className="card">
              <h3>Đơn hàng</h3>
              <CountList counts={d.body.orders.byStatus} labels={ORDER_STATUS} testId="dash-orders" />
              <p>
                Đã thanh toán đủ: <strong data-testid="dash-fully-paid">{d.body.orders.fullyPaid}</strong> · Thiếu địa chỉ: <strong>{d.body.orders.addressMissing}</strong>
              </p>
            </div>
            <div className="card">
              <h3>Tiền</h3>
              <p>
                COD phải thu (đơn đã xác nhận): <strong data-testid="dash-cod">{formatVnd(d.body.orders.codTotal)}</strong>
              </p>
              <p>Còn thiếu tiền hàng: {formatVnd(d.body.orders.outstandingTotal)}</p>
              <CountList counts={d.body.orders.confirmedByPaymentStatus} labels={PAYMENT_STATUS_LABEL} testId="dash-payments" />
            </div>
            <div className="card">
              <h3>Lô xuất &amp; duyệt</h3>
              <p>
                Chờ duyệt: <strong>{d.body.exports.awaitingApproval}</strong>
              </p>
              <CountList counts={d.body.exports.versionsByStatus} labels={VERSION_STATUS_LABEL} testId="dash-versions" />
            </div>
            <div className="card">
              <h3>Vận chuyển</h3>
              <CountList counts={d.body.shipping.shipmentsByStatus} labels={SHIPMENT_STATUS} testId="dash-shipments" />
              <p>
                COD đơn đã giao: {formatVnd(d.body.shipping.deliveredCod)} · Ngoại lệ đang mở: <strong>{sum(d.body.shipping.openExceptionsByKind)}</strong> · Đơn đứng yên cần người xử lý:{' '}
                <strong>{d.body.followUps.HANDED_TO_STAFF ?? 0}</strong>
              </p>
              <p>
                Đối soát COD: {d.body.shipping.remittances.files} tệp, thực nhận {formatVnd(d.body.shipping.remittances.net)}
              </p>
            </div>
            <div className="card">
              <h3>Khách cần chú ý</h3>
              {d.body.riskWatch.length === 0 ? (
                <p className="muted">Không có.</p>
              ) : (
                <ul data-testid="dash-risk">
                  {d.body.riskWatch.map((r) => (
                    <li key={r.customerId}>
                      {r.displayName}: <strong>{label(RISK_LEVEL, r.level)}</strong> (điểm {r.score}) — gợi ý: {r.suggestions.map((s) => label(SUGGESTION, s)).join(', ')}
                    </li>
                  ))}
                </ul>
              )}
              <p className="muted">Chỉ là gợi ý; người quyết định là nhân viên.</p>
            </div>
          </div>
        </section>
      ) : (
        <>
          <h2>Quyền của bạn</h2>
          <div data-testid="permissions">
            {me.body.permissions.map((p) => (
              <span key={p} className="badge">
                {p}
              </span>
            ))}
          </div>
        </>
      )}
    </>
  );
}
