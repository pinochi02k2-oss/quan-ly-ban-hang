import Link from 'next/link';
import { fillPath, formatVnd, label, PAYMENT_STATUS_LABEL, vnTime } from '../../../../lib/format';
import { HOLD_EVENT_LABEL, holdEvidenceHref, holdSummary, ORDER_STATUS_LABEL } from '../../../../lib/holds';
import type { OrderContent, OrderOptions, RequestSummary } from '../../../../lib/order-changes';
import { api, type Me } from '../../../../lib/session';
import { OrderLinks, type OtherOrders } from '../order-links';
import { ReportLateWaybillForm } from '../report-late-waybill-form';
import { ChangePanel } from './change-panel';
import { HoldResolutionForm } from './hold-resolution-form';

interface OrderBody extends OrderContent, OtherOrders {
  id: string;
  status: string;
  warnings: string[];
  financial: { merchandiseTotal: string; netVerifiedPaid: string; outstandingMerchandise: string; finalCod: string; paymentStatus: string; blocksSubmission: boolean };
  createdAt: string;
}
interface HoldBody {
  state: string;
  caseNo: number;
  openedAt: string;
  resolvedAt: string | null;
  events: { id: string; caseNo: number; kind: string; reason: string | null; hasEvidence: boolean; createdAt: string }[];
}

export const dynamic = 'force-dynamic';

const WARNING_LABEL: Readonly<Record<string, string>> = { STOCK_SHORTAGE: 'Thiếu tồn kho', ADDRESS_MISSING: 'Thiếu địa chỉ', NO_ITEMS: 'Đơn không có dòng hàng' };
/** A line that counts for the order needs no word. */
const LINE_STATUS_LABEL: Readonly<Record<string, string>> = { WAITLISTED: 'Chờ hàng', REMOVED: 'Đã bỏ khỏi đơn' };

/**
 * One order with what can be changed about it (step E4 of 11.E) and its hold (11.B). The delivery address is not shown here, only whether
 * there is one. The hold and its events come from the API, which checks `shipments.reconciliation.read_evidence` itself; a refusal is shown
 * as a refusal. An event with a stored file links to the BFF download (the API checks the permission again and audits each read).
 */
export default async function OrderPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [order, options, requests, hold, me] = await Promise.all([
    api<OrderBody>(fillPath('/api/v1/orders/{id}', { id })),
    api<OrderOptions>(fillPath('/api/v1/orders/{id}/change-options', { id })),
    api<{ items: RequestSummary[] }>(fillPath('/api/v1/orders/{id}/change-requests', { id })),
    api<HoldBody>(fillPath('/api/v1/orders/{id}/hold', { id })),
    api<Me>('/api/v1/me'),
  ]);
  if (order.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem đơn hàng.</p>;
  if (order.status === 404 || order.status === 400) return <p role="alert" data-testid="order-not-found">Không tìm thấy đơn hàng.</p>;
  if (order.status !== 200) return <p role="alert">Không tải được dữ liệu (mã {order.status}).</p>;
  const o = order.body;
  const may = (permission: string) => me.status === 200 && me.body.permissions.includes(permission);
  return (
    <>
      <p>
        <Link href="/app/orders">← Đơn hàng</Link>
      </p>
      <h1>
        Đơn <code>{o.id}</code>
      </h1>
      <p>
        <span className="badge">{label(ORDER_STATUS_LABEL, o.status)}</span> · Thanh toán: {label(PAYMENT_STATUS_LABEL, o.financial.paymentStatus)} · Địa chỉ giao: {o.shipTo ? 'đã có' : 'chưa có'} · Tạo lúc {vnTime(o.createdAt)}
      </p>
      {o.warnings.length > 0 && (
        <p role="status" className="blocked" data-testid="order-warnings">
          {o.warnings.map((w) => label(WARNING_LABEL, w)).join(' · ')}
        </p>
      )}
      <OrderLinks follows={o.follows} followedBy={o.followedBy} />

      <h2>Dòng hàng</h2>
      <div className="table-wrap">
        <table data-testid="order-items">
          <thead>
            <tr>
              <th>Sản phẩm</th>
              <th>SL</th>
              <th>Đơn giá</th>
              <th>Giảm</th>
            </tr>
          </thead>
          <tbody>
            {o.items.map((i) => (
              <tr key={i.id}>
                <td>
                  {i.productName} <span className="muted">({i.sku})</span> {i.status !== 'ACTIVE' && <span className="badge">{label(LINE_STATUS_LABEL, i.status)}</span>}
                </td>
                <td>{i.quantity}</td>
                <td>{formatVnd(i.unitPrice)}</td>
                <td>{formatVnd(i.lineDiscount)}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>

      <h2>Tiền</h2>
      <dl className="totals" data-testid="order-money">
        <dt>Tiền hàng</dt>
        <dd>{formatVnd(o.financial.merchandiseTotal)}</dd>
        <dt>Giảm cả đơn</dt>
        <dd>{formatVnd(o.orderDiscount)}</dd>
        <dt>Phí giao</dt>
        <dd>{formatVnd(o.shippingFee)}</dd>
        <dt>Đã thanh toán (đã xác minh)</dt>
        <dd>{formatVnd(o.financial.netVerifiedPaid)}</dd>
        <dt>Còn thiếu tiền hàng</dt>
        <dd>{formatVnd(o.financial.outstandingMerchandise)}</dd>
        <dt>COD cuối</dt>
        <dd>{formatVnd(o.financial.finalCod)}</dd>
      </dl>
      {o.financial.blocksSubmission && <p className="muted">Đơn này đang bị chặn gửi hãng vận chuyển.</p>}

      {options.status === 200 && requests.status === 200 ? (
        <ChangePanel orderId={o.id} version={o.version} options={options.body} requests={requests.body.items} mayAsk={may('orders.manage')} />
      ) : (
        <p role="alert">Không tải được phần đổi hoặc huỷ đơn.</p>
      )}

      <h2>Hold đơn</h2>
      {hold.status !== 403 && (
        <p>
          <Link href="/app/order-holds" data-testid="all-holds-link">
            Tất cả hold đang mở →
          </Link>
        </p>
      )}
      {hold.status === 404 ? (
        <p data-testid="hold-none">Đơn này chưa có hold.</p>
      ) : hold.status === 403 ? (
        <p role="status" data-testid="hold-forbidden">
          Bạn không có quyền xem hold của đơn.
        </p>
      ) : hold.status !== 200 ? (
        <p role="alert">Không tải được hold (mã {hold.status}).</p>
      ) : (
        <section className="card" data-testid="hold-panel" aria-label="Hold của đơn">
          <p>
            <span className={hold.body.state === 'OPEN' ? 'badge blocked' : 'badge'}>{holdSummary(hold.body.state, hold.body.caseNo)}</span> · mở lúc {vnTime(hold.body.openedAt)}
            {hold.body.resolvedAt && <> · giải quyết lúc {vnTime(hold.body.resolvedAt)}</>}
          </p>
          <ol className="history" data-testid="hold-events">
            {hold.body.events.map((e) => (
              <li key={e.id}>
                <strong>{label(HOLD_EVENT_LABEL, e.kind)}</strong> · ca {e.caseNo} · <span className="muted">{vnTime(e.createdAt)}</span>
                {e.reason && <> — {e.reason}</>}
                {e.hasEvidence && (
                  <>
                    {' '}
                    <a href={holdEvidenceHref(o.id, e.id)} data-testid={`hold-evidence-${e.id}`} aria-label={`Tải bằng chứng của sự kiện ca ${e.caseNo}`}>
                      Tải bằng chứng
                    </a>
                  </>
                )}
              </li>
            ))}
          </ol>
          {hold.body.state === 'OPEN' && <HoldResolutionForm orderId={o.id} />}
        </section>
      )}
      {may('shipments.reconciliation.report_late_success') && <ReportLateWaybillForm orderId={o.id} />}
    </>
  );
}
