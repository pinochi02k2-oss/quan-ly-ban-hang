import { Module } from '@nestjs/common';
import { AuditModule } from '../audit/audit.module';
import { ReencryptTenant, SealedColumnRepository } from './application/reencrypt';
import { PgSealedColumnRepository } from './infrastructure/pg-sealed-columns.repository';

/** Key operations (10.6, ADR-014): re-encryption after a data-key rotation. Operated from the CLI, not the API. */
@Module({
  imports: [AuditModule],
  providers: [{ provide: SealedColumnRepository, useClass: PgSealedColumnRepository }, ReencryptTenant],
  exports: [ReencryptTenant],
})
export class KeysModule {}
