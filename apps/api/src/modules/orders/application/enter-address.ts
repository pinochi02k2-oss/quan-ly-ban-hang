import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { holdCustomer } from '../../customers/application/hold-customer';
import { CustomerRepository } from '../../customers/application/ports';
import { AddressBook, CustomerPii, type AddressView } from '../../customers/application/use-cases';
import { Outbox } from '../../outbox/application/outbox.port';
import { OrderService, versionConflict, type OrderView, type ShipTo } from './order-service';
import { OrderRepository, type OrderRow } from './ports';
import { finish } from './use-cases';

export interface EnterAddressInput {
  recipientName: string;
  phone: string;
  provinceCode: string;
  wardCode: string;
  line: string;
  /** Also for the next orders of this buyer. False changes nothing about the default. */
  isDefault: boolean;
  /** The stored address that this one takes the place of, as the person saw it. Null: another address. */
  corrects: { addressId: string; version: number } | null;
}

/** What makes two addresses the same one. */
const PARTS = ['recipientName', 'phone', 'provinceCode', 'districtCode', 'wardCode', 'line'] as const;
type Parts = Pick<ShipTo, (typeof PARTS)[number]>;
const differing = (a: Parts, b: Parts) => PARTS.filter((k) => a[k] !== b[k]);

/**
 * Stores an address with the buyer and freezes it into their order, both or none of it. Two calls could stop between them: then the buyer
 * has the address and the order does not, and a second try stores it twice.
 */
@Injectable()
export class EnterOrderAddress {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly orders: OrderRepository,
    private readonly customers: CustomerRepository,
    private readonly pii: CustomerPii,
    private readonly book: AddressBook,
    private readonly service: OrderService,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(auth: AuthContext, orderId: string, expectedVersion: number, { corrects, isDefault, ...typed }: EnterAddressInput): Promise<OrderView> {
    const parts: Parts = { ...typed, phone: this.pii.normalizeOrReject(typed.phone), districtCode: null };
    return this.tx.inTenant(auth, async (t) => {
      // The customer is held before the order is locked, as everywhere. An order never changes its buyer.
      const seen = await this.orders.getOrder(t, orderId);
      if (!seen) throw notFound();
      await holdCustomer(this.customers, t, seen.customerId, { alone: true });
      const o = await this.service.lockForChange(t, orderId, expectedVersion);
      if (!o) throw notFound();
      const stored = (await this.customers.addressesFor(t, o.customerId)).filter((a) => a.status === 'active').map((a) => this.pii.address(auth.tenantId, a));
      const seenByThem = corrects && stored.find((a) => a.id === corrects.addressId && a.id === o.shipAddressId && a.version === corrects.version);
      if (corrects && !seenByThem) throw conflict('ADDRESS_CHANGED');
      const { id: addressId, recipientName, phone, provinceCode, districtCode, wardCode, line } = seenByThem
        ? await this.correct(t, auth, seenByThem, parts, isDefault)
        : await this.another(t, auth, o, stored, parts, isDefault);
      const to: ShipTo = { addressId, recipientName, phone, provinceCode, districtCode, wardCode, line };
      const has = this.service.shipTo(auth, o);
      // A higher version alone would end an approval, so an order that has this address already stays as it is.
      if (has?.addressId === addressId && differing(has, to).length === 0) return this.unchanged(t, auth, orderId);
      if (!(await this.orders.updateOrder(t, orderId, expectedVersion, { shipAddress: this.service.sealAddress(auth, to) }))) throw versionConflict();
      return finish(t, auth, { audit: this.audit, outbox: this.outbox, service: this.service }, orderId, 'order.updated', 'order.changed', { fields: ['addressId'] });
    });
  }

  /** Another address of the buyer. One that they have already is not stored again, and of two that are alike the order keeps the one that it has. */
  private async another(t: Tx, auth: AuthContext, o: OrderRow, stored: AddressView[], parts: Parts, isDefault: boolean): Promise<AddressView> {
    const alike = stored.filter((s) => differing(s, parts).length === 0);
    const same = alike.find((s) => s.id === o.shipAddressId) ?? alike[0];
    if (!same) return this.book.add(t, auth, o.customerId, { ...parts, isDefault });
    return isDefault && !same.isDefault ? this.book.update(t, auth, same.id, same.version, { isDefault }) : same;
  }

  private async correct(t: Tx, auth: AuthContext, now: AddressView, parts: Parts, isDefault: boolean): Promise<AddressView> {
    const patch = { ...Object.fromEntries(differing(now, parts).map((k) => [k, parts[k]])), ...(isDefault && !now.isDefault ? { isDefault } : {}) };
    return Object.keys(patch).length === 0 ? now : this.book.update(t, auth, now.id, now.version, patch);
  }

  private async unchanged(t: Tx, auth: AuthContext, orderId: string): Promise<OrderView> {
    const view = await this.service.view(t, auth, orderId);
    if (!view) throw notFound();
    return view;
  }
}
