import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { CustomersModule } from '../customers/customers.module';
import { ExportsModule } from '../exports/exports.module';
import { IdentityModule } from '../identity/identity.module';
import { OrdersModule } from '../orders/orders.module';
import { OutboxModule } from '../outbox/outbox.module';
import { ShippingModule } from '../shipping/shipping.module';
import { ChangeRequestRepository } from './application/ports';
import { ChangeSituation } from './application/situation';
import { ChangeRequestDesk, DecideOrderChange, RecordChangeOutcome, RequestOrderChange, WithdrawOrderChange } from './application/use-cases';
import { ReadChangeRequests } from './application/views';
import { PgChangeRequestRepository } from './infrastructure/pg-change-request.repository';
import { OrderChangesController } from './interface/http/order-changes.controller';

/** Requests to change an order that a carrier has (ADR-016 §3.3 point 6 and §3.10; Phase 12, step E1 of 11.E). Nothing imports this module. */
@Module({
  imports: [AuditModule, OutboxModule, IdentityModule, CustomersModule, OrdersModule, ExportsModule, ShippingModule],
  controllers: [OrderChangesController],
  providers: [{ provide: ChangeRequestRepository, useClass: PgChangeRequestRepository }, ChangeSituation, ReadChangeRequests, ChangeRequestDesk, RequestOrderChange, DecideOrderChange, WithdrawOrderChange, RecordChangeOutcome],
})
export class OrderChangesModule {}
