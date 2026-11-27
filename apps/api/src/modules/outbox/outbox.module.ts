import { Module } from '@nestjs/common';
import { Outbox } from './application/outbox.port';
import { PgOutbox } from './infrastructure/pg-outbox';

@Module({
  providers: [{ provide: Outbox, useClass: PgOutbox }],
  exports: [Outbox],
})
export class OutboxModule {}
