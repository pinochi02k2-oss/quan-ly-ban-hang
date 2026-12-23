import { Module } from '@nestjs/common';
import { Outbox } from './application/outbox.port';
import { OutboxOperations } from './application/outbox-operations.port';
import { PgOutbox } from './infrastructure/pg-outbox';
import { PgOutboxOperations } from './infrastructure/pg-outbox-operations';

@Module({
  providers: [
    { provide: Outbox, useClass: PgOutbox },
    { provide: OutboxOperations, useClass: PgOutboxOperations },
  ],
  exports: [Outbox, OutboxOperations],
})
export class OutboxModule {}
