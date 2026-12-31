import Link from 'next/link';
import { formatVnd, label } from '../../../../lib/format';
import { editHref } from '../../../../lib/order-edit';
import { codSentLabel, lockText, PARCEL_STATE_LABEL, type OrderOptions, type RequestSummary } from '../../../../lib/order-changes';
import { RequestTable } from '../../change-requests/request-table';
import { CancelForm } from './cancel-form';
import { Why } from './why';

/**
 * Whether the order is locked and why, what the carrier has, and what staff can do about it (step E4 of 11.E). The refusals are what the API
 * would answer now; the forms follow `orders.manage`, and the API decides in any case.
 */
export function ChangePanel({ orderId, version, options, requests, mayAsk }: { orderId: string; version: number; options: OrderOptions; requests: RequestSummary[]; mayAsk: boolean }) {
  const { locked, parcel, change, cancel } = options;
  const neither = change.obstacle && change.obstacle.code === cancel.obstacle?.code ? change.obstacle : null;
  return (
    <>
      <h2>Đổi hoặc huỷ đơn</h2>
      <section className="card" data-testid="change-panel" aria-label="Đổi hoặc huỷ đơn">
        <p data-testid="order-lock">
          {neither?.code !== 'ORDER_CANCELLED' && <span className={locked ? 'badge blocked' : 'badge'}>{locked ? 'Đang khoá' : 'Chưa khoá'}</span>} {neither ? <Why obstacle={neither} /> : lockText(options)}
        </p>
        {parcel && (
          <p data-testid="order-parcel">
            {parcel.carrierCode} {parcel.waybill && <code>{parcel.waybill}</code>} · {label(PARCEL_STATE_LABEL, parcel.state)}
            {parcel.codSent !== null && <> · {codSentLabel(parcel.state)}: {formatVnd(parcel.codSent)}</>}
            {!parcel.tracked && <> · Hệ thống không theo dõi được kiện này, xem trên cổng của hãng.</>}
          </p>
        )}
        {!neither && (
          <>
            {!change.obstacle && mayAsk && (
              <p>
                <Link href={`/app/orders/${orderId}/change`} data-testid="ask-change">
                  Tạo yêu cầu đổi đơn →
                </Link>
              </p>
            )}
            {!locked && mayAsk && (
              <p>
                <Link href={editHref(orderId)}>Sửa đơn này →</Link>
              </p>
            )}
            {change.obstacle && locked && (
              <p>
                <strong>Không đổi được:</strong> <Why obstacle={change.obstacle} />
              </p>
            )}
            {cancel.obstacle && (
              <p>
                <strong>Không huỷ được:</strong> <Why obstacle={cancel.obstacle} />
              </p>
            )}
            {!cancel.obstacle && mayAsk && <CancelForm key={String(cancel.direct)} orderId={orderId} version={version} direct={cancel.direct} parcelState={parcel?.state} />}
          </>
        )}
      </section>
      {requests.length > 0 && (
        <>
          <h3>Các yêu cầu của đơn này</h3>
          <RequestTable items={requests} ofOrder />
        </>
      )}
    </>
  );
}
