import { Global, Module, type DynamicModule } from '@nestjs/common';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import { Redis } from 'ioredis';
import type { DestinationStream } from 'pino';
import { z } from 'zod';
import { APP_CONFIG, type AppConfig } from './config';
import { loggingModule } from './shared/infrastructure/observability/logging';
import { AuditModule } from './modules/audit/audit.module';
import { CatalogModule } from './modules/catalog/catalog.module';
import { CustomersModule } from './modules/customers/customers.module';
import { OrdersModule } from './modules/orders/orders.module';
import { PaymentsModule } from './modules/payments/payments.module';
import { IntegrationsModule } from './modules/integrations/integrations.module';
import { LiveModule } from './modules/live/live.module';
import { PoliciesModule } from './modules/policies/policies.module';
import { ExportsModule } from './modules/exports/exports.module';
import { NotificationsModule } from './modules/notifications/notifications.module';
import { ShippingModule } from './modules/shipping/shipping.module';
import { OrderChangesModule } from './modules/order-changes/order-changes.module';
import { AiModule } from './modules/ai/ai.module';
import { MessagingModule } from './modules/messaging/messaging.module';
import { RiskModule } from './modules/risk/risk.module';
import { AnalyticsModule } from './modules/analytics/analytics.module';
import { BillingModule } from './modules/billing/billing.module';
import { PrivacyModule } from './modules/privacy/privacy.module';
import { KeysModule } from './modules/keys/keys.module';
import { IdentityModule } from './modules/identity/identity.module';
import { OperationsModule } from './modules/operations/operations.module';
import { OutboxModule } from './modules/outbox/outbox.module';
import { WorkerOperationsModule } from './modules/worker-operations/worker-operations.module';
import { PlatformModule } from './modules/platform/platform.module';
import { Clock, FunctionClock, SystemClock } from './shared/application/clock';
import { Idempotency, IdempotencyStore } from './shared/application/idempotency';
import { RateLimiter } from './shared/application/rate-limiter';
import { PgIdempotencyStore } from './shared/infrastructure/pg-idempotency.store';
import { IdempotencyInterceptor } from './shared/interface/idempotency.interceptor';
import { TransactionRunner } from './shared/application/transaction';
import { MemoryRateLimiter, RedisRateLimiter } from './shared/infrastructure/rate-limiters';
import { KeyManagement, KeyProvider } from './shared/application/keys';
import { KeyRing } from './shared/infrastructure/security/key-ring';
import { LocalKeyProvider, SimulatedKms } from './shared/infrastructure/security/key-providers';
import { RateLimitGuard } from './shared/interface/rate-limit.guard';
import { VisitorAddress } from './shared/interface/visitor-address';
import { AdapterRegistry } from './shared/infrastructure/adapter-registry';
import { SimulatorRule } from './shared/infrastructure/simulator-rule';
import { queryOne } from './shared/infrastructure/db/sql';
import { API_POOL_MAX, DATABASE_POOL_MAX, Db } from './shared/infrastructure/db/db';
import { PiiCipher } from './shared/application/pii';
import { NodePiiCipher } from './shared/infrastructure/security/pii-cipher';

export interface AppOverrides {
  /** Test hook: controllable time source (TOTP). */
  clock?: () => number;
  /** Test hook: capture structured logs. */
  logDestination?: DestinationStream;
  /** Database connections of this process, 10 without it. Only the worker sets it (ADR-022 WO-3 point 3). */
  databasePoolMax?: number;
  /** Adapter bindings (later phases register carriers, comment sources, AI, …). */
  adapters?: AdapterRegistry;
}

/** The label that the administrator gave the database (migration 0011). */
async function deploymentLabel(db: Db): Promise<string | undefined> {
  const row = await db.withoutTenant((tx) => queryOne(tx, z.object({ environment: z.string() }), 'SELECT environment FROM public.deployment_environment'));
  return row?.environment;
}

/** Shared kernel: configuration, database unit of work, clock. */
@Global()
@Module({})
class SharedModule {
  static register(config: AppConfig, overrides: AppOverrides): DynamicModule {
    return {
      module: SharedModule,
      imports: [loggingModule({ level: config.LOG_LEVEL, destination: overrides.logDestination })],
      providers: [
        { provide: APP_CONFIG, useValue: config },
        // Nothing that could be simulated is built before this has compared APP_ENV with the label of the database.
        { provide: SimulatorRule, inject: [Db], useFactory: (db: Db) => SimulatorRule.of(config, () => deploymentLabel(db)) },
        {
          provide: AdapterRegistry,
          inject: [SimulatorRule],
          useFactory: (rule: SimulatorRule): AdapterRegistry => {
            const registry = overrides.adapters ?? new AdapterRegistry();
            registry.assertSafeFor(rule); // SIM-01: never boot production with a simulator
            return registry;
          },
        },
        { provide: Clock, useValue: overrides.clock ? new FunctionClock(overrides.clock) : new SystemClock() },
        { provide: DATABASE_POOL_MAX, useValue: overrides.databasePoolMax ?? API_POOL_MAX },
        Db,
        // ADR-014: envelope encryption. The key provider wraps per-tenant data keys; the key ring keeps them
        // unwrapped in memory and is loaded before each tenant transaction.
        {
          provide: KeyProvider,
          inject: [AdapterRegistry, SimulatorRule],
          useFactory: (registry: AdapterRegistry, rule: SimulatorRule): KeyProvider => {
            if (config.KMS_PROVIDER === 'simulated') {
              registry.register({ port: 'kms', provider: 'simulated', simulated: true });
              registry.assertSafeFor(rule);
              return new SimulatedKms(Buffer.from(config.PII_ENCRYPTION_KEY, 'base64'));
            }
            return LocalKeyProvider.fromConfig(config);
          },
        },
        {
          provide: KeyRing,
          inject: [Db, KeyProvider],
          useFactory: (db: Db, provider: KeyProvider): KeyRing => {
            const ring = new KeyRing(db, provider);
            db.setTenantKeyLoader((tenantId) => ring.ensure(tenantId));
            return ring;
          },
        },
        { provide: KeyManagement, useExisting: KeyRing },
        { provide: PiiCipher, inject: [KeyRing], useFactory: (ring: KeyRing) => new NodePiiCipher(config.PII_ENCRYPTION_KEY, config.PII_HMAC_KEY, ring) },
        { provide: TransactionRunner, useExisting: Db },
        {
          provide: RateLimiter,
          inject: [Clock],
          useFactory: (clock: Clock): RateLimiter =>
            config.REDIS_URL
              ? // enableOfflineQueue off: while Redis is down commands fail at once and the memory fallback answers (FAIL-03).
                new RedisRateLimiter(new Redis(config.REDIS_URL, { maxRetriesPerRequest: 1, lazyConnect: true, enableOfflineQueue: false }), 'rl:', new MemoryRateLimiter(clock))
              : new MemoryRateLimiter(clock),
        },
        VisitorAddress,
        // Registered before the identity module's AuthGuard, so IP limits apply before any auth work.
        { provide: APP_GUARD, useClass: RateLimitGuard },
        { provide: IdempotencyStore, useClass: PgIdempotencyStore },
        Idempotency,
        { provide: APP_INTERCEPTOR, useClass: IdempotencyInterceptor },
      ],
      exports: [APP_CONFIG, Clock, Db, TransactionRunner, RateLimiter, VisitorAddress, AdapterRegistry, SimulatorRule, PiiCipher, KeyProvider, KeyManagement],
    };
  }
}

@Module({})
export class AppModule {
  static register(config: AppConfig, overrides: AppOverrides = {}): DynamicModule {
    return {
      module: AppModule,
      imports: [SharedModule.register(config, overrides), PlatformModule, AuditModule, OutboxModule, OperationsModule, IdentityModule, CatalogModule, CustomersModule, OrdersModule, PaymentsModule, IntegrationsModule, LiveModule, PoliciesModule, ExportsModule, NotificationsModule, ShippingModule, OrderChangesModule, AiModule, MessagingModule, RiskModule, AnalyticsModule, BillingModule, PrivacyModule, KeysModule, WorkerOperationsModule],
    };
  }
}
