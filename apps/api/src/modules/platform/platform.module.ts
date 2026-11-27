import { Controller, Get, Injectable, Module } from '@nestjs/common';
import { ApiTags } from '@nestjs/swagger';
import { TransactionRunner, type Tx } from '../../shared/application/transaction';
import { execute } from '../../shared/infrastructure/db/sql';
import { Public } from '../../shared/interface/decorators';

// Small module; layers kept in one file deliberately: port, use case, adapter, controller.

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

@Module({
  controllers: [HealthController],
  providers: [CheckHealth, { provide: HealthProbe, useClass: PgHealthProbe }],
})
export class PlatformModule {}
