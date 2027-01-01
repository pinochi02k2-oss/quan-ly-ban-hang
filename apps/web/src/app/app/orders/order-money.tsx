import { formatVnd } from '../../../lib/format';
import type { OrderMoney as Money } from '../../../lib/order-edit';

/** The money of an order as the API computes it. */
export function OrderMoney({ order: { financial: f, shippingFee, orderDiscount } }: { order: Money }) {
  const amounts = {
    'Tiền hàng': f.merchandiseTotal,
    'Giảm cả đơn': orderDiscount,
    'Phí giao': shippingFee,
    'Đã thanh toán (đã xác minh)': f.netVerifiedPaid,
    'Còn thiếu tiền hàng': f.outstandingMerchandise,
    'Tiền thu khi giao (COD)': f.finalCod,
  };
  return (
    <>
      <dl className="totals" data-testid="order-money">
        {Object.entries(amounts).map(([name, amount]) => (
          <div key={name}>
            <dt>{name}</dt>
            <dd>{formatVnd(amount)}</dd>
          </div>
        ))}
      </dl>
      {f.blocksSubmission && <p className="muted">Đơn này đang bị chặn gửi hãng vận chuyển vì thanh toán.</p>}
    </>
  );
}
