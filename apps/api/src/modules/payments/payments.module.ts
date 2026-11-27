import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { OrdersModule } from '../orders/orders.module';
import { OutboxModule } from '../outbox/outbox.module';
import { PaymentRepository } from './application/ports';
import { GetFinancialSummary, ListOrderPayments, RecordPayment, RecordRefund, RejectPayment, VerifyPayment } from './application/use-cases';
import { PgPaymentRepository } from './infrastructure/pg-payment.repository';
import { PaymentsController } from './interface/http/payments.controller';

/** The payment ledger (FINANCIAL_AND_COD_RULES §3). Depends on orders; orders only read the ledger, never write it. */
@Module({
  imports: [AuditModule, OutboxModule, OrdersModule],
  controllers: [PaymentsController],
  providers: [{ provide: PaymentRepository, useClass: PgPaymentRepository }, RecordPayment, VerifyPayment, RejectPayment, RecordRefund, ListOrderPayments, GetFinancialSummary],
  exports: [PaymentRepository],
})
export class PaymentsModule {}
