import { Module } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../config';
import { AdapterRegistry } from '../../shared/infrastructure/adapter-registry';
import { SimulatorRule } from '../../shared/infrastructure/simulator-rule';
import { AuditAnchorStore, DisabledAnchorStore } from './application/anchor-store.port';
import { AuditLog } from './application/audit-log.port';
import { AnchorAuditHead, ListAuditEvents, VerifyAuditChain } from './application/use-cases/audit-queries';
import { PgAuditLog } from './infrastructure/pg-audit-log';
import { SimulatedWormStore } from './infrastructure/simulated-worm-store';
import { AuditController } from './interface/http/audit.controller';

/** ADR-015: the anchor store for this configuration. The simulated store is refused in production (SIM-01) and on staging (SIM-06). */
export function anchorStoreFor(config: Pick<AppConfig, 'AUDIT_ANCHOR_STORE' | 'AUDIT_ANCHOR_DIR'>, registry: AdapterRegistry, rule: SimulatorRule): AuditAnchorStore {
  if (config.AUDIT_ANCHOR_STORE === 'disabled') return new DisabledAnchorStore();
  if (!registry.list().some((b) => b.port === 'audit-anchor')) registry.register({ port: 'audit-anchor', provider: 'worm-sim', simulated: true });
  registry.assertSafeFor(rule);
  return new SimulatedWormStore(config.AUDIT_ANCHOR_DIR);
}

@Module({
  controllers: [AuditController],
  providers: [
    { provide: AuditLog, useClass: PgAuditLog },
    // ADR-015: anchors of the audit head outside the database.
    {
      provide: AuditAnchorStore,
      inject: [APP_CONFIG, AdapterRegistry, SimulatorRule],
      useFactory: anchorStoreFor,
    },
    ListAuditEvents,
    VerifyAuditChain,
    AnchorAuditHead,
  ],
  exports: [AuditLog, AnchorAuditHead, VerifyAuditChain],
})
export class AuditModule {}
