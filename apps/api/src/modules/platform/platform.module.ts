import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { z } from 'zod';
import { ApiTags } from '@nestjs/swagger';
import { TransactionRunner, type Tx } from '../../shared/application/transaction';
import { execute, queryMany } from '../../shared/infrastructure/db/sql';
import { PlatformScoped, Public } from '../../shared/interface/decorators';

// Small module; layers kept in one file deliberately: port, use case, adapter, controller.

export interface IntegrationReadinessView {
  provider: string;
  category: string;
  level: 'NOT_VERIFIED' | 'DOCUMENTED' | 'SANDBOX_VERIFIED' | 'CONTRACT_SIGNED' | 'PRODUCTION_VERIFIED';
  evidence: string;
  verifiedAt: Date | null;
  fallback: string;
}

/** application port */
export abstract class ReadinessRepository {
  abstract list(tx: Tx): Promise<IntegrationReadinessView[]>;
}

/** application port */
export abstract class HealthProbe {
  abstract ping(tx: Tx): Promise<void>;
}

/** application use case */
@Injectable()
export class CheckHealth {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly probe: HealthProbe,
  ) {}

  async execute(): Promise<{ status: 'ok' }> {
    await this.tx.withoutTenant((t) => this.probe.ping(t));
    return { status: 'ok' };
  }
}

/** application use case: integration readiness levels (ADR-010) — never claims more than the evidence. */
@Injectable()
export class ListIntegrationReadiness {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ReadinessRepository,
  ) {}

  execute(): Promise<IntegrationReadinessView[]> {
    return this.tx.withoutTenant((t) => this.repo.list(t));
  }
}

const readinessRow = z.object({
  provider: z.string(),
  category: z.string(),
  level: z.enum(['NOT_VERIFIED', 'DOCUMENTED', 'SANDBOX_VERIFIED', 'CONTRACT_SIGNED', 'PRODUCTION_VERIFIED']),
  evidence: z.string(),
  verifiedAt: z.date().nullable(),
  fallback: z.string(),
});

/** infrastructure adapter */
@Injectable()
export class PgReadinessRepository extends ReadinessRepository {
  list(tx: Tx): Promise<IntegrationReadinessView[]> {
    return queryMany(tx, readinessRow, 'SELECT provider, category, level, evidence, verified_at::timestamptz AS "verifiedAt", fallback FROM integration_readiness ORDER BY category, provider');
  }
}

/** infrastructure adapter */
@Injectable()
export class PgHealthProbe extends HealthProbe {
  async ping(tx: Tx): Promise<void> {
    await execute(tx, 'SELECT 1');
  }
}

/** interface */
@ApiTags('platform')
@Controller('health')
export class HealthController {
  constructor(private readonly checkHealth: CheckHealth) {}

  @Get()
  @Public()
  health() {
    return this.checkHealth.execute();
  }
}

/** interface */
@ApiTags('platform')
@Controller('integrations')
export class IntegrationsController {
  constructor(private readonly readiness: ListIntegrationReadiness) {}

  @Get('readiness')
  @PlatformScoped()
  async list() {
    return { items: await this.readiness.execute() };
  }
}

@Module({
  controllers: [HealthController, IntegrationsController],
  providers: [
    CheckHealth,
    { provide: HealthProbe, useClass: PgHealthProbe },
    ListIntegrationReadiness,
    { provide: ReadinessRepository, useClass: PgReadinessRepository },
  ],
})
export class PlatformModule {}
