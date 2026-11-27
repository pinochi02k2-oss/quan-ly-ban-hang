import { Controller, Get } from '@nestjs/common';
import { Public } from './common/decorators';
import { Db } from './db/db.service';

@Controller('health')
export class HealthController {
  constructor(private readonly db: Db) {}

  @Get()
  @Public()
  async health() {
    await this.db.withoutTenant((tx) => tx.query('SELECT 1'));
    return { status: 'ok' };
  }
}
