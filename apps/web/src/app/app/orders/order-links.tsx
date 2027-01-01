import Link from 'next/link';
import { label, vnTime } from '../../../lib/format';
import { ORDER_STATUS_LABEL } from '../../../lib/holds';

export interface OtherOrders {
  /** Set for a later order: the first one of the buyer, and why this one was opened beside it. */
  follows: { orderId: string; no: number; reason: string | null; at: string } | null;
  followedBy: { orderId: string; no: number; status: string; at: string }[];
}

/**
 * The other orders of the same buyer in the livestream (part 2 of 11.F, ADR-016 T-11): goods that came after the first one was sent or
 * cancelled are in an order of their own, with a parcel of its own. Nothing is shown when there is only one.
 */
export function OrderLinks({ follows, followedBy }: OtherOrders) {
  if (!follows && followedBy.length === 0) return null;
  return (
    <section className="card" data-testid="order-links" aria-label="Các đơn khác của khách trong phiên live này">
      {follows && (
        <>
          <p>
            Đây là đơn thứ {follows.no} của khách trong phiên live này, mở lúc {vnTime(follows.at)} vì các đơn trước không nhận thêm hàng được nữa.{' '}
            <Link href={`/app/orders/${follows.orderId}`} data-testid="first-order-link">
              Xem đơn đầu →
            </Link>
          </p>
          {follows.reason && <p className="muted">Lý do: {follows.reason}</p>}
        </>
      )}
      {followedBy.length > 0 && (
        <>
          <p>Khách này còn đơn khác trong phiên live, mở sau đơn này:</p>
          <ul>
            {followedBy.map((o) => (
              <li key={o.orderId}>
                <Link href={`/app/orders/${o.orderId}`}>Đơn thứ {o.no}</Link> <span className="badge">{label(ORDER_STATUS_LABEL, o.status)}</span> <span className="muted">mở lúc {vnTime(o.at)}</span>
              </li>
            ))}
          </ul>
        </>
      )}
    </section>
  );
}
