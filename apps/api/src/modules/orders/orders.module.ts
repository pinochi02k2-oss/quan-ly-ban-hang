import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CustomersModule } from '../customers/customers.module';
import { OutboxModule } from '../outbox/outbox.module';
import { OrderService } from './application/order-service';
import { OrderRepository } from './application/ports';
import { AddOrderItem, CancelOrder, ConfirmOrder, CreateOrder, GetOrder, ListOrders, RemoveOrderItem, UpdateOrder, UpdateOrderItem } from './application/use-cases';
import { PgOrderRepository } from './infrastructure/pg-order.repository';
import { OrdersController } from './interface/http/orders.controller';

@Module({
  imports: [AuditModule, OutboxModule, CatalogModule, CustomersModule],
  controllers: [OrdersController],
  providers: [
    { provide: OrderRepository, useClass: PgOrderRepository },
    OrderService,
    CreateOrder,
    ListOrders,
    GetOrder,
    UpdateOrder,
    AddOrderItem,
    UpdateOrderItem,
    RemoveOrderItem,
    ConfirmOrder,
    CancelOrder,
  ],
  exports: [OrderRepository, OrderService],
})
export class OrdersModule {}
