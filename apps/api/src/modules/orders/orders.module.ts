import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CustomersModule } from '../customers/customers.module';
import { OutboxModule } from '../outbox/outbox.module';
import { PoliciesModule } from '../policies/policies.module';
import { ApplyOrderChange } from './application/apply-change';
import { OrderCancellation } from './application/cancel';
import { EnterOrderAddress } from './application/enter-address';
import { OrderService } from './application/order-service';
import { OrderRepository } from './application/ports';
import { AddOrderItem, CancelOrder, ConfirmOrder, CreateOrder, GetOrder, ListOrders, RefreshOrderSummaries, RemoveOrderItem, UpdateOrder, UpdateOrderItem } from './application/use-cases';
import { ReadOrderWorklist } from './application/worklist';
import { PgOrderRepository } from './infrastructure/pg-order.repository';
import { OrdersController } from './interface/http/orders.controller';
import { AddressesController } from './interface/http/addresses.controller';
import { AddressRepository, AddressValidator, BrowseAdminUnits, GetAddressValidation, ValidateOrderAddress } from './application/address-validation';
import { PgAddressRepository } from './infrastructure/pg-address.repository';

@Module({
  imports: [AuditModule, OutboxModule, CatalogModule, CustomersModule, PoliciesModule],
  controllers: [OrdersController, AddressesController],
  providers: [
    { provide: OrderRepository, useClass: PgOrderRepository },
    OrderService,
    ApplyOrderChange,
    OrderCancellation,
    CreateOrder,
    ListOrders,
    ReadOrderWorklist,
    GetOrder,
    UpdateOrder,
    EnterOrderAddress,
    AddOrderItem,
    UpdateOrderItem,
    RemoveOrderItem,
    ConfirmOrder,
    CancelOrder,
    RefreshOrderSummaries,
    // 7.2: address validation against the administrative dataset.
    { provide: AddressRepository, useClass: PgAddressRepository },
    AddressValidator,
    ValidateOrderAddress,
    GetAddressValidation,
    BrowseAdminUnits,
  ],
  exports: [OrderRepository, OrderService, ApplyOrderChange, OrderCancellation, RefreshOrderSummaries, AddressValidator],
})
export class OrdersModule {}
