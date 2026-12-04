import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config';
import { AdapterRegistry } from '../../shared/infrastructure/adapter-registry';
import { AuditModule } from '../audit/audit.module';
import { OutboxModule } from '../outbox/outbox.module';
import { BillingModule } from '../billing/billing.module';
import { CredentialVault, SocialAccountRepository, WEBHOOK_SOURCES, WebhookEventRepository, type WebhookSource } from './application/ports';
import { ConnectSocialAccount, DisconnectSocialAccount, IngestWebhook, ListSocialAccounts } from './application/use-cases';
import { FacebookPageSimWebhookSource } from './infrastructure/adapters/facebook-page-sim/webhook-source';
import { PgCredentialVault, PgSocialAccountRepository, PgWebhookEventRepository } from './infrastructure/pg-integrations';
import { SocialAccountsController, WebhooksController } from './interface/http/integrations.controller';

/**
 * Webhook sources bound in an environment. Simulators are never bound in production (SIM-01); the
 * database also rejects simulated rows there (SIM-02). No real provider is bound yet (honesty rule).
 */
export function webhookSourcesFor(environment: AppConfig['NODE_ENV']): WebhookSource[] {
  return environment === 'production' ? [] : [new FacebookPageSimWebhookSource()];
}

@Module({
  imports: [AuditModule, OutboxModule, BillingModule],
  controllers: [SocialAccountsController, WebhooksController],
  providers: [
    { provide: CredentialVault, useClass: PgCredentialVault },
    { provide: SocialAccountRepository, useClass: PgSocialAccountRepository },
    { provide: WebhookEventRepository, useClass: PgWebhookEventRepository },
    {
      provide: WEBHOOK_SOURCES,
      inject: [APP_CONFIG, AdapterRegistry],
      useFactory: (config: AppConfig, registry: AdapterRegistry): WebhookSource[] => {
        const sources = webhookSourcesFor(config.NODE_ENV);
        for (const s of sources) {
          if (!registry.list().some((b) => b.port === 'webhook_source' && b.provider === s.provider)) registry.register({ port: 'webhook_source', provider: s.provider, simulated: s.simulated });
        }
        registry.assertSafeFor(config.NODE_ENV);
        return sources;
      },
    },
    ConnectSocialAccount,
    ListSocialAccounts,
    DisconnectSocialAccount,
    IngestWebhook,
  ],
  exports: [CredentialVault, SocialAccountRepository],
})
export class IntegrationsModule {}
