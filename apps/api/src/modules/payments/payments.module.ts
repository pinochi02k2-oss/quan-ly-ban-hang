import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { OrderChangesModule } from '../order-changes/order-changes.module';
import { OrdersModule } from '../orders/orders.module';
import { OutboxModule } from '../outbox/outbox.module';
import { PoliciesModule } from '../policies/policies.module';
import { PaymentRepository } from './application/ports';
import { GetFinancialSummary, ListOrderPayments, RecordPayment, RecordRefund, RejectPayment, VerifyPayment } from './application/use-cases';
import { PgPaymentRepository } from './infrastructure/pg-payment.repository';
import { PgReconciliationRepository } from './infrastructure/pg-reconciliation.repository';
import { ReconciliationController } from './interface/http/reconciliation.controller';
import { ReconciliationRepository } from './application/reconciliation-ports';
import {
  ConfirmReconciliationItem,
  CreatePayeeAccount,
  GetOrderVietQr,
  GetReconciliationRun,
  ImportBankStatement,
  ListPayeeAccounts,
  ListReconciliationItems,
  RejectReconciliationItem,
} from './application/reconciliation';
import { PaymentsController } from './interface/http/payments.controller';

/** The payment ledger (FINANCIAL_AND_COD_RULES §3). Depends on orders and on the requests about them; both only read the ledger, never write it. */
@Module({
  imports: [AuditModule, OutboxModule, OrdersModule, OrderChangesModule, PoliciesModule],
  controllers: [PaymentsController, ReconciliationController],
  providers: [
    { provide: PaymentRepository, useClass: PgPaymentRepository },
    RecordPayment,
    VerifyPayment,
    RejectPayment,
    RecordRefund,
    ListOrderPayments,
    GetFinancialSummary,
    // Bank-statement reconciliation and VietQR (step 6.8).
    { provide: ReconciliationRepository, useClass: PgReconciliationRepository },
    ImportBankStatement,
    GetReconciliationRun,
    ListReconciliationItems,
    ConfirmReconciliationItem,
    RejectReconciliationItem,
    CreatePayeeAccount,
    ListPayeeAccounts,
    GetOrderVietQr,
  ],
  exports: [PaymentRepository],
})
export class PaymentsModule {}
