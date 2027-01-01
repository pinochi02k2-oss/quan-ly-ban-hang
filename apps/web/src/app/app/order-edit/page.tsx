import Link from 'next/link';
import { addressText } from '../../../lib/change-form';
import { fillPath, formatVnd, label, vnTime } from '../../../lib/format';
import { isUuid, orderCode, ORDER_STATUS_LABEL } from '../../../lib/holds';
import { CHANGE_ERROR_TEXT, lockText, type OrderOptions } from '../../../lib/order-changes';
import { checkText, editHref, listedLineText, missingText, undoesText, WHO_ENTERS_ADDRESSES, WITHOUT_ADDRESS_HREF, type EditedOrder, type FoundGoods, type ListedOrder, type StoredAddress } from '../../../lib/order-edit';
import { places, streets } from '../../../lib/places';
import { api, type Me } from '../../../lib/session';
import { KeepsTyped } from '../change-requests/use-write';
import { OrderMoney } from '../orders/order-money';
import { AddressSection } from './address-section';
import { ApprovedFirst } from './approved-first';
import { DeliveryForm } from './delivery-form';
import { GoodsSection } from './goods-section';
import { HowItGoesOn } from './how-it-goes-on';

export const dynamic = 'force-dynamic';

interface CustomerBody {
  displayName: string;
  addresses: (Omit<StoredAddress, 'text'> & { status: string })[];
}
interface ListBody {
  items: ListedOrder[];
}

/** Another order without an address: the one that comes after this one in the list, or at its end the first one again. Undefined when the list did not come. */
async function nextWithoutAddress(id: string): Promise<string | null | undefined> {
  const other = async (place: string) => {
    const list = await api<ListBody>(`/api/v1/order-worklist?missing=ADDRESS&${place}`);
    return list.status === 200 ? (list.body.items.find((o) => o.id !== id)?.id ?? null) : undefined;
  };
  return (await other(`after=${id}&limit=1`)) ?? other('limit=2');
}

/** What only those who may see buyers get: who it is, their addresses and their other orders. Null when the buyer could not be loaded. */
async function buyerOf(o: EditedOrder) {
  const [customer, list, nextId, provinces] = await Promise.all([
    api<CustomerBody>(fillPath('/api/v1/customers/{id}', { id: o.customerId })),
    api<ListBody>(`/api/v1/order-worklist?customerId=${o.customerId}`),
    nextWithoutAddress(o.id),
    places(),
  ]);
  if (customer.status !== 200) return null;
  const active = customer.body.addresses.filter((a) => a.status === 'active');
  const [now, ...texts] = await streets([o.shipTo, ...active]);
  const orders = list.status === 200 ? list.body.items : [];
  return {
    name: customer.body.displayName,
    now: o.shipTo ? addressText(o.shipTo, now!) : '',
    stored: active.map((a, i): StoredAddress => ({ ...a, text: addressText(a, texts[i]!) })),
    provinces,
    nextId,
    live: orders.find((x) => x.id === o.id)?.livestream,
    others: orders.filter((x) => x.id !== o.id && x.status !== 'CANCELLED'),
  };
}

/**
 * Edits an order that no carrier has: address, goods, shipping fee, discounts and note. Whoever may not see buyers changes the rest. For an
 * order that a carrier has, its own page has the request. The API decides about every change.
 */
export default async function OrderEditPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await searchParams;
  const missing = <p role="alert" data-testid="order-not-found">Không tìm thấy đơn hàng.</p>;
  if (typeof id !== 'string' || !isUuid(id)) return missing;
  const [order, options, me] = await Promise.all([
    api<EditedOrder>(fillPath('/api/v1/orders/{id}', { id })),
    api<OrderOptions>(fillPath('/api/v1/orders/{id}/change-options', { id })),
    api<Me>('/api/v1/me'),
  ]);
  const may = (permission: string) => me.status === 200 && me.body.permissions.includes(permission);
  if (order.status === 403 || (me.status === 200 && !may('orders.manage'))) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền sửa đơn hàng.</p>;
  if (order.status === 404) return missing;
  if (order.status !== 200 || options.status !== 200) return <p role="alert">Không tải được dữ liệu.</p>;
  const o = order.body;
  const { locked, onHold, versions } = options.body;
  const links = (
    <p>
      {may('customers.manage') && (
        <>
          <Link href={WITHOUT_ADDRESS_HREF}>← Đơn thiếu địa chỉ</Link> ·{' '}
        </>
      )}
      <Link href={`/app/orders/${id}`}>Trang của đơn này</Link>
    </p>
  );
  if (o.status === 'CANCELLED' || locked)
    return (
      <>
        {links}
        <h1>Sửa đơn</h1>
        <p role="alert" data-testid="edit-refused">
          {o.status === 'CANCELLED' ? CHANGE_ERROR_TEXT.ORDER_CANCELLED : onHold ? CHANGE_ERROR_TEXT.ORDER_HOLD_OPEN : lockText(options.body)} {o.status !== 'CANCELLED' && <Link href={`/app/orders/${id}`}>Mở trang của đơn →</Link>}
        </p>
      </>
    );

  const maySeeBuyers = may('customers.manage');
  const [goods, buyer] = await Promise.all([api<FoundGoods>(fillPath('/api/v1/orders/{id}/goods', { id })), maySeeBuyers ? buyerOf(o) : null]);
  const lacks = missingText(o);
  /** Everything that a form gets stands in the page, also what it does not show. Only the first one needs the address, and whoever may not see buyers must not get it. */
  const withoutAddress = { ...o, shipTo: null };
  return (
    <KeepsTyped key={id}>
      {links}
      <h1>
        Sửa đơn <code>{orderCode(id)}</code>
        {buyer && ` của ${buyer.name}`}
      </h1>
      <p>
        <span className="badge">{label(ORDER_STATUS_LABEL, o.status)}</span> {buyer?.live && `${buyer.live.title} · `}Tạo lúc {vnTime(o.createdAt)} · Tiền thu khi giao (COD): <strong data-testid="edit-cod">{formatVnd(o.financial.finalCod)}</strong>
      </p>
      <p data-testid="edit-state">
        {lacks ? (
          <span className="error">Chưa gửi được: {lacks}.</span>
        ) : (
          <>
            {versions.next !== 'NEVER' && 'Đơn đã đủ để gửi. '}
            <HowItGoesOn next={versions.next} />
          </>
        )}
      </p>
      <ApprovedFirst undoes={undoesText(versions)} linkToVersions={may('batches.read')}>
        {buyer ? (
          <AddressSection
            order={o}
            now={buyer.now}
            buyer={buyer.name}
            stored={buyer.stored}
            otherOrders={buyer.others.length > 0}
            provinces={buyer.provinces}
            nextId={buyer.nextId}
            next={versions.next}
          />
        ) : (
          <section className="card" data-testid="address" aria-label="Địa chỉ giao">
            <h2>Địa chỉ giao</h2>
            <p>{checkText(o)?.text ?? 'Đơn đã có địa chỉ giao.'}</p>
            {maySeeBuyers ? <p className="error">Chưa tải được thông tin của khách nên chưa sửa được địa chỉ. Tải lại trang.</p> : <p className="muted">{WHO_ENTERS_ADDRESSES}</p>}
          </section>
        )}
        <GoodsSection order={withoutAddress} goods={goods.status === 200 ? goods.body.items : []} more={goods.status === 200 && goods.body.more} />
        <DeliveryForm order={withoutAddress} />
      </ApprovedFirst>
      <h2>Tiền</h2>
      <OrderMoney order={withoutAddress} />
      {buyer && buyer.others.length > 0 && (
        <section className="card" data-testid="other-orders" aria-label="Các đơn khác của khách này">
          <h2>Các đơn khác của khách này</h2>
          <ul>
            {buyer.others.map((x) => (
              <li key={x.id}>
                <Link href={editHref(x.id)}>{x.lines.map(listedLineText).join('; ') || 'Đơn chưa có món nào'}</Link> <span className="badge">{label(ORDER_STATUS_LABEL, x.status)}</span>{' '}
                <span className="muted">
                  {x.livestream ? `${x.livestream.title} · ` : ''}
                  {vnTime(x.createdAt)}
                  {x.warnings.includes('ADDRESS_MISSING') && ' · chưa có địa chỉ'}
                </span>
              </li>
            ))}
          </ul>
        </section>
      )}
    </KeepsTyped>
  );
}
