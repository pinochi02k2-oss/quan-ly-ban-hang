import { Module } from "@nestjs/common";
import { APP_CONFIG, type AppConfig } from "../../config";
import { AdapterRegistry } from "../../shared/infrastructure/adapter-registry";
import { OutboxModule } from "../outbox/outbox.module";
import { PoliciesModule } from "../policies/policies.module";
import { AiReviewLookup, AiReviewQueue, ProposeWithAi } from "./application/ai";
import { AiProviders, AiRepository } from "./application/ports";
import { PgAiRepository } from "./infrastructure/pg-ai.repository";
import { BoundAiProviders } from "./infrastructure/providers";
import { AiReviewsController } from "./interface/http/ai-reviews.controller";

/**
 * AI (ADR-009): proposals only. This module depends on policies and the outbox, never on payments, orders,
 * approvals, shipping or audit (architecture rule `ai-proposes-only`). No real provider is bound yet.
 */
@Module({
  imports: [OutboxModule, PoliciesModule],
  controllers: [AiReviewsController],
  providers: [
    { provide: AiRepository, useClass: PgAiRepository },
    {
      provide: AiProviders,
      inject: [APP_CONFIG, AdapterRegistry],
      useFactory: (
        config: AppConfig,
        registry: AdapterRegistry,
      ): AiProviders => {
        const p = new BoundAiProviders(config.NODE_ENV);
        if (
          p.simulator &&
          !registry
            .list()
            .some((b) => b.port === "ai" && b.provider === "simulated")
        )
          registry.register({
            port: "ai",
            provider: "simulated",
            simulated: true,
          });
        registry.assertSafeFor(config.NODE_ENV);
        return p;
      },
    },
    ProposeWithAi,
    AiReviewQueue,
    AiReviewLookup,
  ],
  exports: [ProposeWithAi, AiProviders, AiReviewLookup],
})
export class AiModule {}
