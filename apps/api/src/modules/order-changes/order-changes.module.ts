import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { CustomersModule } from '../customers/customers.module';
import { ExportsModule } from '../exports/exports.module';
import { IdentityModule } from '../identity/identity.module';
import { OrdersModule } from '../orders/orders.module';
import { OutboxModule } from '../outbox/outbox.module';
import { ShippingModule } from '../shipping/shipping.module';
import { CancellationStanding } from './application/cancellation-standing';
import { FinishCancellation, ReadCancellationEvidence, RecordCancellationOutcome, RequestCancellation } from './application/cancellation-use-cases';
import { ChangeRequestDesk } from './application/desk';
import { ReadOrderOptions } from './application/options';
import { ChangeRequestRepository } from './application/ports';
import { RefundRule } from './application/refund-rule';
import { SettleCancellation } from './application/settle-cancellation';
import { ChangeSituation } from './application/situation';
import { DecideOrderChange, RecordChangeOutcome, RequestOrderChange, WithdrawOrderChange } from './application/use-cases';
import { ReadChangeRequests } from './application/views';
import { PgChangeRequestRepository } from './infrastructure/pg-change-request.repository';
import { OrderCancellationsController } from './interface/http/order-cancellations.controller';
import { OrderChangesController } from './interface/http/order-changes.controller';

/** Requests to change or to cancel an order that a carrier has (ADR-016 §3.3 and §3.10; Phase 12, steps E1, E2 and E4 of 11.E). Payments ask it whether money may go back. */
@Module({
  imports: [AuditModule, OutboxModule, IdentityModule, CustomersModule, OrdersModule, ExportsModule, ShippingModule],
  controllers: [OrderChangesController, OrderCancellationsController],
  providers: [
    { provide: ChangeRequestRepository, useClass: PgChangeRequestRepository },
    ChangeSituation,
    CancellationStanding,
    ReadChangeRequests,
    ReadOrderOptions,
    ChangeRequestDesk,
    SettleCancellation,
    RequestOrderChange,
    DecideOrderChange,
    WithdrawOrderChange,
    RecordChangeOutcome,
    RequestCancellation,
    RecordCancellationOutcome,
    FinishCancellation,
    ReadCancellationEvidence,
    RefundRule,
  ],
  exports: [RefundRule],
})
export class OrderChangesModule {}
