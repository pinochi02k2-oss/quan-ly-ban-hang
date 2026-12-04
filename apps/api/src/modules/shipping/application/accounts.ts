import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict, invalid, notFound } from '../../../shared/application/errors';
import { PiiCipher } from '../../../shared/application/pii';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import type { CarrierCode } from '../domain/carrier';
import { CarrierAdapters, ShippingAccountRepository, type Pickup, type ShippingAccountRow, type SimFaultKind } from './ports';

/** integration_readiness provider per carrier. */
const READINESS_PROVIDER: Record<CarrierCode, string> = { GHN: 'ghn', GHTK: 'ghtk' };
const USABLE_LEVELS = new Set(['SANDBOX_VERIFIED', 'CONTRACT_SIGNED', 'PRODUCTION_VERIFIED']);

/**
 * Connects a shop's shipping account (FR-SHP-1). Honesty rule (ADR-010): a real carrier account is
 * refused until that carrier is SANDBOX_VERIFIED and an adapter is bound; today only simulated accounts
 * can be connected, and the database refuses those in production.
 */
@Injectable()
export class ConnectShippingAccount {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: ShippingAccountRepository,
    private readonly adapters: CarrierAdapters,
    private readonly pii: PiiCipher,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, p: { carrierCode: CarrierCode; displayName: string; simulated: boolean; pickup: Pickup; defaultService: string }): Promise<ShippingAccountRow> {
    return this.tx.inTenant(auth, async (t) => {
      if (!p.simulated) {
        const level = await this.accounts.readiness(t, READINESS_PROVIDER[p.carrierCode]);
        if (!level || !USABLE_LEVELS.has(level)) throw conflict('INTEGRATION_NOT_VERIFIED', { provider: READINESS_PROVIDER[p.carrierCode], level: level ?? 'UNKNOWN' });
      }
      const probe = { carrierCode: p.carrierCode, isSimulated: p.simulated } as ShippingAccountRow;
      if (!this.adapters.for(probe)) throw conflict('CARRIER_ADAPTER_UNAVAILABLE', { carrier: p.carrierCode, simulated: p.simulated });
      const id = await this.accounts.insert(t, {
        tenantId: auth.tenantId,
        carrierCode: p.carrierCode,
        displayName: p.displayName,
        isSimulated: p.simulated,
        pickupEnc: this.pii.seal(auth.tenantId, 'shipping.pickup', JSON.stringify({ name: p.pickup.name, phone: p.pickup.phone, addressLine: p.pickup.addressLine })),
        pickupProvince: p.pickup.provinceCode,
        pickupWard: p.pickup.wardCode,
        defaultService: p.defaultService,
        createdBy: auth.userId,
      });
      if (!id) throw conflict('SHIPPING_ACCOUNT_EXISTS');
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'shipping.account_connected',
        entityType: 'shipping_account',
        entityId: id,
        data: { carrierCode: p.carrierCode, simulated: p.simulated },
      });
      const row = await this.accounts.get(t, id);
      if (!row) throw notFound();
      return row;
    });
  }
}

@Injectable()
export class ListShippingAccounts {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: ShippingAccountRepository,
  ) {}

  execute(auth: AuthContext): Promise<ShippingAccountRow[]> {
    return this.tx.inTenant(auth, (t) => this.accounts.list(t));
  }
}

@Injectable()
export class DisableShippingAccount {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: ShippingAccountRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, id: string): Promise<ShippingAccountRow> {
    return this.tx.inTenant(auth, async (t) => {
      const a = await this.accounts.get(t, id, true);
      if (!a) throw notFound();
      if (a.status === 'active') {
        await this.accounts.disable(t, id);
        await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'shipping.account_disabled', entityType: 'shipping_account', entityId: id, data: {} });
      }
      const after = await this.accounts.get(t, id);
      if (!after) throw notFound();
      return after;
    });
  }
}

/** Test/demo only: scripts the simulator's next responses for a simulated account. Real accounts: 409. */
@Injectable()
export class QueueSimulatorFaults {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: ShippingAccountRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, id: string, kinds: SimFaultKind[]): Promise<{ queued: number }> {
    return this.tx.inTenant(auth, async (t) => {
      const a = await this.accounts.get(t, id);
      if (!a) throw notFound();
      if (!a.isSimulated) throw conflict('NOT_A_SIMULATED_ACCOUNT');
      if (kinds.length === 0) throw invalid('NO_FAULTS');
      await this.accounts.queueFaults(t, auth.tenantId, id, kinds);
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'shipping.simulator_faults_queued', entityType: 'shipping_account', entityId: id, data: { kinds } });
      return { queued: kinds.length };
    });
  }
}

/** Test/demo only: queues a tracking event in the simulated carrier's feed for one of its waybills. Real accounts: 409. */
@Injectable()
export class PushSimulatorTracking {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly accounts: ShippingAccountRepository,
  ) {}

  execute(auth: AuthContext, id: string, e: { waybill: string; rawStatus: string; occurredAt: Date }): Promise<{ queued: true }> {
    return this.tx.inTenant(auth, async (t) => {
      const a = await this.accounts.get(t, id);
      if (!a) throw notFound();
      if (!a.isSimulated) throw conflict('NOT_A_SIMULATED_ACCOUNT');
      await this.accounts.pushSimTracking(t, auth.tenantId, id, e);
      return { queued: true as const };
    });
  }
}
