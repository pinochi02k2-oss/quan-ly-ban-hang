import { Module } from '@nestjs/common';
import { AdapterRegistry } from '../../shared/infrastructure/adapter-registry';
import { SimulatorRule } from '../../shared/infrastructure/simulator-rule';
import { AuditModule } from '../audit/audit.module';
import { OutboxModule } from '../outbox/outbox.module';
import { BillingModule } from '../billing/billing.module';
import { CredentialVault, SocialAccountRepository, WEBHOOK_SOURCES, WebhookEventRepository, type WebhookSource } from './application/ports';
import { ConnectSocialAccount, DisconnectSocialAccount, IngestWebhook, ListSocialAccounts } from './application/use-cases';
import { FacebookPageSimWebhookSource } from './infrastructure/adapters/facebook-page-sim/webhook-source';
import { PgCredentialVault, PgSocialAccountRepository, PgWebhookEventRepository } from './infrastructure/pg-integrations';
import { SocialAccountsController, WebhooksController } from './interface/http/integrations.controller';

/**
 * Webhook sources bound here. Simulators are never bound in production (SIM-01); the database also rejects
 * simulated rows there (SIM-02). No real provider is bound yet (honesty rule).
 */
export function webhookSourcesFor(rule: SimulatorRule): WebhookSource[] {
  return rule.allows('webhook_source') ? [new FacebookPageSimWebhookSource()] : [];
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
      inject: [SimulatorRule, AdapterRegistry],
      useFactory: (rule: SimulatorRule, registry: AdapterRegistry): WebhookSource[] => {
        const sources = webhookSourcesFor(rule);
        for (const s of sources) {
          if (!registry.list().some((b) => b.port === 'webhook_source' && b.provider === s.provider)) registry.register({ port: 'webhook_source', provider: s.provider, simulated: s.simulated });
        }
        registry.assertSafeFor(rule);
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
