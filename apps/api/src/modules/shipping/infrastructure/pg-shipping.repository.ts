import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryMany, queryOne } from '../../../shared/infrastructure/db/sql';
import { ShippingAccountRepository, type ShippingAccountRow, type SimFaultKind } from '../application/ports';
import type { CarrierCode } from '../domain/carrier';

const accountRow: z.ZodType<ShippingAccountRow> = z.object({
  id: z.string(),
  carrierCode: z.enum(['GHN', 'GHTK']),
  displayName: z.string(),
  isSimulated: z.boolean(),
  status: z.enum(['active', 'disabled']),
  pickupProvince: z.string(),
  pickupWard: z.string(),
  defaultService: z.string(),
  createdAt: z.date(),
});
const SELECT = `SELECT id, carrier_code AS "carrierCode", display_name AS "displayName", is_simulated AS "isSimulated", status,
  pickup_province AS "pickupProvince", pickup_ward AS "pickupWard", default_service AS "defaultService", created_at AS "createdAt" FROM shipping_accounts`;

@Injectable()
export class PgShippingAccountRepository extends ShippingAccountRepository {
  async insert(
    tx: Tx,
    p: { tenantId: string; carrierCode: CarrierCode; displayName: string; isSimulated: boolean; pickupEnc: string; pickupProvince: string; pickupWard: string; defaultService: string; createdBy: string },
  ): Promise<string | undefined> {
    const r = await queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO shipping_accounts (tenant_id, carrier_code, display_name, is_simulated, pickup_enc, pickup_province, pickup_ward, default_service, created_by)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) ON CONFLICT (tenant_id, carrier_code, display_name) DO NOTHING RETURNING id`,
      [p.tenantId, p.carrierCode, p.displayName, p.isSimulated, p.pickupEnc, p.pickupProvince, p.pickupWard, p.defaultService, p.createdBy],
    );
    return r?.id;
  }

  get(tx: Tx, id: string, lock = false): Promise<ShippingAccountRow | undefined> {
    return queryOne(tx, accountRow, `${SELECT} WHERE id = $1${lock ? ' FOR UPDATE' : ''}`, [id]);
  }

  list(tx: Tx): Promise<ShippingAccountRow[]> {
    return queryMany(tx, accountRow, `${SELECT} ORDER BY created_at, id`);
  }

  async disable(tx: Tx, id: string): Promise<void> {
    await execute(tx, "UPDATE shipping_accounts SET status = 'disabled', disabled_at = now() WHERE id = $1 AND status = 'active'", [id]);
  }

  async readiness(tx: Tx, provider: string): Promise<string | undefined> {
    return (await queryOne(tx, z.object({ level: z.string() }), 'SELECT level FROM integration_readiness WHERE provider = $1', [provider]))?.level;
  }

  async pushSimTracking(tx: Tx, tenantId: string, accountId: string, e: { waybill: string; rawStatus: string; occurredAt: Date }): Promise<void> {
    await execute(tx, 'INSERT INTO carrier_sim_events (tenant_id, shipping_account_id, waybill, raw_status, occurred_at) VALUES ($1, $2, $3, $4, $5)', [tenantId, accountId, e.waybill, e.rawStatus, e.occurredAt]);
  }

  async queueFaults(tx: Tx, tenantId: string, accountId: string, kinds: SimFaultKind[]): Promise<void> {
    for (const k of kinds) await execute(tx, 'INSERT INTO carrier_sim_faults (tenant_id, shipping_account_id, kind) VALUES ($1, $2, $3)', [tenantId, accountId, k]);
  }
}
