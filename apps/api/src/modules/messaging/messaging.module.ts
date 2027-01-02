import { Module } from '@nestjs/common';
import { AdapterRegistry } from '../../shared/infrastructure/adapter-registry';
import { SimulatorRule } from '../../shared/infrastructure/simulator-rule';
import { AiModule } from '../ai/ai.module';
import { AuditModule } from '../audit/audit.module';
import { CustomersModule } from '../customers/customers.module';
import { OrdersModule } from '../orders/orders.module';
import { OutboxModule } from '../outbox/outbox.module';
import { PoliciesModule } from '../policies/policies.module';
import {
  AutoSendMessage,
  CancelMessage,
  CreateTemplateVersion,
  DraftMessage,
  ListMessages,
  ListTemplates,
  MessageComposer,
  MessageReader,
  SendMessage,
} from './application/messaging';
import { MessageChannels, MessagingRepository } from './application/ports';
import { BoundMessageChannels } from './infrastructure/channels';
import { PgMessagingRepository } from './infrastructure/pg-messaging.repository';
import { MessagingController } from './interface/http/messaging.controller';

/** Customer messaging (9.3): templates, drafts, consent-checked sends. Clipboard and simulated channels only. */
@Module({
  imports: [AuditModule, OutboxModule, PoliciesModule, CustomersModule, OrdersModule, AiModule],
  controllers: [MessagingController],
  providers: [
    { provide: MessagingRepository, useClass: PgMessagingRepository },
    {
      provide: MessageChannels,
      inject: [SimulatorRule, AdapterRegistry],
      useFactory: (rule: SimulatorRule, registry: AdapterRegistry): MessageChannels => {
        const c = new BoundMessageChannels(rule);
        if (c.simulator && !registry.list().some((b) => b.port === 'messaging' && b.provider === 'simulated'))
          registry.register({
            port: 'messaging',
            provider: 'simulated',
            simulated: true,
          });
        registry.assertSafeFor(rule);
        return c;
      },
    },
    MessageReader,
    MessageComposer,
    CreateTemplateVersion,
    ListTemplates,
    DraftMessage,
    SendMessage,
    CancelMessage,
    ListMessages,
    AutoSendMessage,
  ],
  exports: [AutoSendMessage],
})
export class MessagingModule {}
