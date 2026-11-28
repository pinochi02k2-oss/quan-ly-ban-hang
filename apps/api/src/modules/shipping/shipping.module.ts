import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config';
import { TransactionRunner } from '../../shared/application/transaction';
import { AdapterRegistry } from '../../shared/infrastructure/adapter-registry';
import { AuditModule } from '../audit/audit.module';
import { ConnectShippingAccount, DisableShippingAccount, ListShippingAccounts, QueueSimulatorFaults } from './application/accounts';
import { CarrierAdapters, ShippingAccountRepository } from './application/ports';
import { BoundCarrierAdapters } from './infrastructure/carrier-adapters';
import { PgShippingAccountRepository } from './infrastructure/pg-shipping.repository';
import { ShippingAccountsController } from './interface/http/shipping-accounts.controller';

/** Shipping (Phase 8): accounts and the carrier port (8.1). Every bound adapter is declared in the registry (ADR-010). */
@Module({
  imports: [AuditModule],
  controllers: [ShippingAccountsController],
  providers: [
    { provide: ShippingAccountRepository, useClass: PgShippingAccountRepository },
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
  ],
  exports: [CarrierAdapters, ShippingAccountRepository],
})
export class ShippingModule {}
