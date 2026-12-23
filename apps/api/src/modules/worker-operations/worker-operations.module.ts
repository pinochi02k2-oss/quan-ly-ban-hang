import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { IdentityModule } from '../identity/identity.module';
import { OutboxModule } from '../outbox/outbox.module';
import { ListDeadEvents, ReadWorkerHealth, ReplayDeadEvent } from './application/use-cases';

/** Operator actions on the worker (ADR-022 WO-5): commands only, no routes. Apart from the outbox module, which identity imports. */
@Module({
  imports: [AuditModule, OutboxModule, IdentityModule],
  providers: [ReplayDeadEvent, ListDeadEvents, ReadWorkerHealth],
})
export class WorkerOperationsModule {}
