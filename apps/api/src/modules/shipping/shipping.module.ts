import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config';
import { TransactionRunner } from '../../shared/application/transaction';
import { AdapterRegistry } from '../../shared/infrastructure/adapter-registry';
import { AuditModule } from '../audit/audit.module';
import { ExportsModule } from '../exports/exports.module';
import { OutboxModule } from '../outbox/outbox.module';
import { ConnectShippingAccount, DisableShippingAccount, ListShippingAccounts, PushSimulatorTracking, QueueSimulatorFaults } from './application/accounts';
import { OpenOrderHold } from './application/order-hold';
import { OrderHoldRepository } from './application/order-hold-ports';
import { ShipmentRepository } from './application/shipment-ports';
import { ImportCarrierResults, ListResultImports } from './application/result-import';
import { ImportCodRemittance, ReadRemittances } from './application/remittance';
import { RemittanceRepository } from './application/remittance-ports';
import { PgRemittanceRepository } from './infrastructure/pg-remittance.repository';
import { RemittancesController } from './interface/http/remittances.controller';
import { ImportBlockRepository, ResultImportRepository } from './application/result-import-ports';
import { PgImportBlockRepository, PgResultImportRepository } from './infrastructure/pg-result-import.repository';
import { CheckPostSubmissionChange, CheckPostSubmissionChangeForTenant, CreateShipment, IngestTrackingEvents, PollActiveShipments, ReadShipments, RefreshShipment, ResolveShipmentException } from './application/tracking';
import { CloseCodException, ListCodExceptions, ListPaymentReviewsAtCarrier, ReadCodEvidence } from './application/cod-exceptions';
import { CodExceptionRepository } from './application/cod-exception-ports';
import { PgCodExceptionRepository } from './infrastructure/pg-cod-exception.repository';
import { CodExceptionsController } from './interface/http/cod-exceptions.controller';
import { PgOrderHoldRepository } from './infrastructure/pg-order-hold.repository';
import { PgShipmentRepository } from './infrastructure/pg-shipment.repository';
import { FollowUpRepository, ListFollowUps, ResolveFollowUp, RunFollowUps, StopFollowUps } from './application/followup';
import { PgFollowUpRepository } from './infrastructure/pg-followup.repository';
import { PoliciesModule } from '../policies/policies.module';
import { ShipmentsController } from './interface/http/shipments.controller';
import { FollowUpsController } from './interface/http/followups.controller';
import { CarrierAdapters, CarrierResultRepository, ShippingAccountRepository } from './application/ports';
import { SubmitApprovedItem } from './application/submit-approved-item';
import { OrderParcels } from './application/parcel';
import { RecordParcelEnd } from './application/parcel-end';
import { RunDueLookups } from './application/lookups';
import { DispatchVersion, ProcessDispatchItem, ReadSubmissions } from './application/dispatch';
import { DispatchRepository } from './application/dispatch-ports';
import { PgDispatchRepository } from './infrastructure/pg-dispatch.repository';
import { DispatchController } from './interface/http/dispatch.controller';
import { OperationsModule } from '../operations/operations.module';
import { IdentityModule } from '../identity/identity.module';
import { StartFileBSubmission } from './application/file-b-start';
import { FileBStartRepository } from './application/file-b-start-ports';
import { PgFileBStartRepository } from './infrastructure/pg-file-b-start.repository';
import { OpenReconciliationRequest, ReadResolutionStatus, ResolveCarrierOutcome } from './application/resolution';
import { ResolutionRepository } from './application/resolution-ports';
import { PgResolutionRepository } from './infrastructure/pg-resolution.repository';
import { ResolutionsController } from './interface/http/resolutions.controller';
import { OrderHoldsController } from './interface/http/order-holds.controller';
import { ReconciliationListsController } from './interface/http/reconciliation-lists.controller';
import { ListAwaitingCarrierResults, ListOrderHolds } from './application/reconciliation-lists';
import { ReportLateSuccess } from './application/report-late-success';
import { ReadHoldEvidence, ReadOrderHold, ResolveHold } from './application/hold-resolution';
import { AdoptLateWaybill } from './application/adopt-late-waybill';
import { LateWaybillRepository } from './application/late-waybill-ports';
import { PgLateWaybillRepository } from './infrastructure/pg-late-waybill.repository';
import { PgCarrierResultRepository } from './infrastructure/pg-carrier-result.repository';
import { BoundCarrierAdapters } from './infrastructure/carrier-adapters';
import { PgShippingAccountRepository } from './infrastructure/pg-shipping.repository';
import { ShippingAccountsController } from './interface/http/shipping-accounts.controller';

/** Shipping (Phase 8): accounts and the carrier port (8.1); submission of approved items (8.2). Every bound adapter is declared in the registry (ADR-010). */
@Module({
  imports: [AuditModule, OutboxModule, ExportsModule, PoliciesModule, IdentityModule, OperationsModule],
  controllers: [ShippingAccountsController, DispatchController, ShipmentsController, RemittancesController, FollowUpsController, ResolutionsController, OrderHoldsController, ReconciliationListsController, CodExceptionsController],
  providers: [
    { provide: ShippingAccountRepository, useClass: PgShippingAccountRepository },
    { provide: CarrierResultRepository, useClass: PgCarrierResultRepository },
    { provide: DispatchRepository, useClass: PgDispatchRepository },
    { provide: ShipmentRepository, useClass: PgShipmentRepository },
    { provide: CodExceptionRepository, useClass: PgCodExceptionRepository },
    ListCodExceptions,
    ListPaymentReviewsAtCarrier,
    CloseCodException,
    ReadCodEvidence,
    { provide: OrderHoldRepository, useClass: PgOrderHoldRepository },
    OpenOrderHold,
    ReportLateSuccess,
    ResolveHold,
    { provide: LateWaybillRepository, useClass: PgLateWaybillRepository },
    AdoptLateWaybill,
    ReadOrderHold,
    ReadHoldEvidence,
    { provide: FollowUpRepository, useClass: PgFollowUpRepository },
    RunFollowUps,
    StopFollowUps,
    ResolveFollowUp,
    ListFollowUps,
    { provide: ResultImportRepository, useClass: PgResultImportRepository },
    { provide: ImportBlockRepository, useClass: PgImportBlockRepository },
    { provide: FileBStartRepository, useClass: PgFileBStartRepository },
    { provide: ResolutionRepository, useClass: PgResolutionRepository },
    OpenReconciliationRequest,
    ResolveCarrierOutcome,
    ReadResolutionStatus,
    ListOrderHolds,
    ListAwaitingCarrierResults,
    StartFileBSubmission,
    { provide: RemittanceRepository, useClass: PgRemittanceRepository },
    {
      provide: CarrierAdapters,
      inject: [APP_CONFIG, AdapterRegistry, TransactionRunner],
      useFactory: (config: AppConfig, registry: AdapterRegistry, tx: TransactionRunner): CarrierAdapters => {
        const adapters = new BoundCarrierAdapters(config.NODE_ENV, tx);
        for (const a of adapters.bound()) {
          const provider = `${a.carrier.toLowerCase()}${a.simulated ? '-sim' : ''}`;
          if (!registry.list().some((b) => b.port === 'carrier' && b.provider === provider)) registry.register({ port: 'carrier', provider, simulated: a.simulated });
        }
        registry.assertSafeFor(config.NODE_ENV);
        return adapters;
      },
    },
    ConnectShippingAccount,
    ListShippingAccounts,
    DisableShippingAccount,
    QueueSimulatorFaults,
    SubmitApprovedItem,
    OrderParcels,
    RecordParcelEnd,
    DispatchVersion,
    ProcessDispatchItem,
    ReadSubmissions,
    PushSimulatorTracking,
    CreateShipment,
    IngestTrackingEvents,
    RefreshShipment,
    PollActiveShipments,
    CheckPostSubmissionChange,
    CheckPostSubmissionChangeForTenant,
    RunDueLookups,
    ReadShipments,
    ResolveShipmentException,
    ImportCarrierResults,
    ListResultImports,
    ImportCodRemittance,
    ReadRemittances,
  ],
  exports: [RunFollowUps, StopFollowUps, CarrierAdapters, ShippingAccountRepository, SubmitApprovedItem, OrderParcels, RecordParcelEnd, ProcessDispatchItem, CreateShipment, PollActiveShipments, CheckPostSubmissionChange, RunDueLookups],
})
export class ShippingModule {}
