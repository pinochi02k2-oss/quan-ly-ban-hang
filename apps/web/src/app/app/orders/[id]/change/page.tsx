import Link from 'next/link';
import { addressText, sameAddress } from '../../../../../lib/change-form';
import { fillPath } from '../../../../../lib/format';
import type { OrderContent, OrderOptions, ShipTo } from '../../../../../lib/order-changes';
import { places, streets } from '../../../../../lib/places';
import { api, type Me } from '../../../../../lib/session';
import { Why } from '../why';
import { ChangeForm } from './change-form';

export const dynamic = 'force-dynamic';

interface CustomerBody {
  addresses: (Omit<ShipTo, 'addressId'> & { id: string; status: string })[];
}

/**
 * The form for a request to change an order that a carrier has (step E4 of 11.E). It opens with what the order says now. The addresses of the
 * buyer come from the customer, for people who may see customers; the API writes down that somebody looked.
 */
export default async function AskChangePage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const [order, options, me] = await Promise.all([api<OrderContent>(fillPath('/api/v1/orders/{id}', { id })), api<OrderOptions>(fillPath('/api/v1/orders/{id}/change-options', { id })), api<Me>('/api/v1/me')]);
  if (order.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem đơn hàng.</p>;
  if (order.status !== 200 || options.status !== 200 || me.status !== 200) return <p role="alert" data-testid="order-not-found">Không tìm thấy đơn hàng.</p>;
  const back = (
    <p>
      <Link href={`/app/orders/${id}`}>← Đơn hàng này</Link>
    </p>
  );
  const { change, parcel } = options.body;
  if (change.obstacle || !me.body.permissions.includes('orders.manage')) {
    return (
      <>
        {back}
        <h1>Yêu cầu đổi đơn</h1>
        <p role="alert" data-testid="change-refused">
          {change.obstacle ? <Why obstacle={change.obstacle} /> : 'Bạn không có quyền đổi đơn hàng.'}
        </p>
      </>
    );
  }

  const o = order.body;
  const mayMove = change.parts.some((p) => p.part === 'ADDRESS' && p.obstacle === null);
  const customer = mayMove ? await api<CustomerBody>(fillPath('/api/v1/customers/{id}', { id: o.customerId })) : null;
  const others = customer?.status === 200 ? customer.body.addresses.filter((a) => a.status === 'active' && !sameAddress(o.shipTo, a)) : null;
  const [now, ...texts] = await streets([o.shipTo, ...(others ?? [])]);
  return (
    <>
      {back}
      <h1>Yêu cầu đổi đơn</h1>
      <p className="muted">Sửa những gì cần đổi rồi gửi. Đơn chưa thay đổi cho tới khi một người khác duyệt. Muốn thêm hàng thì tạo một đơn mới.</p>
      <ChangeForm
        key={o.version}
        orderId={id}
        order={o}
        parts={change.parts}
        tracked={parcel?.tracked ?? true}
        addressNow={o.shipTo && addressText(o.shipTo, now!)}
        otherAddresses={others && others.map((a, i) => ({ id: a.id, text: addressText(a, texts[i]!) }))}
        provinces={others ? await places() : []}
      />
    </>
  );
}
