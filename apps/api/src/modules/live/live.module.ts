import { Module } from '@nestjs/common';
import { AiModule } from '../ai/ai.module';
import { AuditModule } from '../audit/audit.module';
import { CatalogModule } from '../catalog/catalog.module';
import { CustomersModule } from '../customers/customers.module';
import { IntegrationsModule } from '../integrations/integrations.module';
import { OrdersModule } from '../orders/orders.module';
import { OutboxModule } from '../outbox/outbox.module';
import { ApplyAiReview } from './application/apply-ai-review';
import { CommentProcessor } from './application/comment-processor';
import { ConsolidateLivestream, ListConsolidationRuns } from './application/consolidation';
import { ListGoodsForOrder } from './application/goods-for-order';
import { LiveRepository } from './application/ports';
import { ListReviewQueue, ReadReviewItem } from './application/review-queue';
import {
  AddLiveCode,
  ChangeLivestreamStatus,
  CreateLivestream,
  GetLivestream,
  ImportComments,
  ListComments,
  ListLivestreamChannels,
  ListLivestreams,
  ProcessWebhookEvent,
  ResolveReviewItem,
} from './application/use-cases';
import { PgLiveRepository } from './infrastructure/pg-live.repository';
import { LiveController } from './interface/http/live.controller';

/** Livestreams, live codes, comment intake (manual, CSV, webhook), the rule parser and the review queue. */
@Module({
  imports: [AuditModule, OutboxModule, CatalogModule, CustomersModule, IntegrationsModule, OrdersModule, AiModule],
  controllers: [LiveController],
  providers: [
    { provide: LiveRepository, useClass: PgLiveRepository },
    CommentProcessor,
    ApplyAiReview,
    CreateLivestream,
    ListLivestreamChannels,
    ListLivestreams,
    GetLivestream,
    ChangeLivestreamStatus,
    AddLiveCode,
    ImportComments,
    ProcessWebhookEvent,
    ListComments,
    ListReviewQueue,
    ReadReviewItem,
    ResolveReviewItem,
    ConsolidateLivestream,
    ListConsolidationRuns,
    ListGoodsForOrder,
  ],
  exports: [ApplyAiReview, ProcessWebhookEvent, ConsolidateLivestream],
})
export class LiveModule {}
