import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { judgeAddress, type AddressReason, type AddressResult } from '../domain/address-judgement';
import { OrderService, type OrderView, type ShipTo, type TenantRef } from './order-service';
import type { OrderRow } from './ports';

export interface DatasetInfo {
  version: string;
  readiness: 'NOT_VERIFIED' | 'VERIFIED';
  provinceCount: number;
  wardCount: number;
}

export interface ValidationLog {
  id: string;
  orderId: string;
  orderVersion: number;
  runId: string | null;
  datasetVersion: string | null;
  carrierCode: string | null;
  result: AddressResult;
  reasons: AddressReason[];
  validatedAt: Date;
}

/** Read-only access to the global administrative dataset, and the tenant's validation log. */
export abstract class AddressRepository {
  abstract activeDataset(tx: Tx): Promise<DatasetInfo | undefined>;
  abstract provinces(tx: Tx, version: string): Promise<{ code: string; fullName: string }[]>;
  abstract wards(tx: Tx, version: string, provinceCode: string): Promise<{ code: string; fullName: string }[]>;
  /** Full names by code; a code the dataset does not have is absent. */
  abstract provinceNames(tx: Tx, version: string, codes: string[]): Promise<Map<string, string>>;
  /** By ward code, whatever province the caller expects it in; a code the dataset does not have is absent. */
  abstract wardsByCode(tx: Tx, version: string, codes: string[]): Promise<Map<string, { provinceCode: string; fullName: string }>>;
  /** Of these wards, the ones the carrier has a mapping for. */
  abstract carrierWards(tx: Tx, carrierCode: string, version: string, wardCodes: string[]): Promise<Set<string>>;
  abstract insertLogs(tx: Tx, tenantId: string, logs: readonly Omit<ValidationLog, 'id' | 'validatedAt'>[]): Promise<ValidationLog[]>;
  abstract latestLog(tx: Tx, orderId: string): Promise<ValidationLog | undefined>;
}

export interface AddressJudgement {
  result: AddressResult;
  reasons: AddressReason[];
  datasetVersion: string | null;
  provinceName: string | null;
  wardName: string | null;
}

/**
 * Validates an order's frozen delivery address against the active dataset (and optionally one
 * carrier's mapping) and appends the result to address_validation_logs.
 */
@Injectable()
export class AddressValidator {
  constructor(
    private readonly repo: AddressRepository,
    private readonly service: OrderService,
  ) {}

  async validateOrder(tx: Tx, auth: TenantRef, orderId: string, carrierCode: string | null): Promise<ValidationLog> {
    const order = await this.service.view(tx, auth, orderId);
    if (!order) throw notFound();
    return (await this.validate(tx, auth, [order], { runId: null, carrierCode }))[0]!;
  }

  /** The orders of a consolidation run, with the same few statements for any number of them. */
  validateForRun(tx: Tx, auth: TenantRef, runId: string, orders: readonly OrderRow[]): Promise<ValidationLog[]> {
    return this.validate(tx, auth, orders.map((o) => ({ id: o.id, version: o.version, shipTo: this.service.shipTo(auth, o) })), { runId, carrierCode: null });
  }

  private async validate(tx: Tx, auth: TenantRef, orders: readonly Pick<OrderView, 'id' | 'version' | 'shipTo'>[], p: Pick<ValidationLog, 'runId' | 'carrierCode'>): Promise<ValidationLog[]> {
    const judgements = await this.judge(tx, orders.map((o) => o.shipTo), p.carrierCode);
    return this.repo.insertLogs(tx, auth.tenantId, orders.map((o, n) => {
      const { result, reasons, datasetVersion } = judgements[n]!;
      return { orderId: o.id, orderVersion: o.version, ...p, datasetVersion, result, reasons };
    }));
  }

  /**
   * The same judgement for many addresses, in the given order (null: an order without one), without writing a log.
   * Staleness checks recompute it for a whole livestream again and again, so the number of reads never grows with the
   * number of addresses.
   */
  async judge(tx: Tx, addresses: readonly (ShipTo | null)[], carrierCode: string | null = null): Promise<AddressJudgement[]> {
    const dataset = await this.repo.activeDataset(tx);
    const distinct = (code: (a: ShipTo) => string) => [...new Set(addresses.flatMap((a) => (a ? [code(a)] : [])))];
    const wardCodes = distinct((a) => a.wardCode);
    const provinces = dataset ? await this.repo.provinceNames(tx, dataset.version, distinct((a) => a.provinceCode)) : undefined;
    const wards = dataset ? await this.repo.wardsByCode(tx, dataset.version, wardCodes) : undefined;
    const mapped = dataset && carrierCode ? await this.repo.carrierWards(tx, carrierCode, dataset.version, wardCodes) : undefined;
    return addresses.map((a) => {
      const province = a ? provinces?.get(a.provinceCode) : undefined;
      const ward = a ? wards?.get(a.wardCode) : undefined;
      const judged = judgeAddress(a, {
        datasetVersion: dataset?.version ?? null,
        provinceKnown: province !== undefined,
        wardProvinceCode: ward?.provinceCode ?? null,
        // Left out when no carrier was asked for: `false` would mean "this carrier has no mapping".
        ...(a && mapped ? { carrierMapped: mapped.has(a.wardCode) } : {}),
      });
      return { ...judged, datasetVersion: dataset?.version ?? null, provinceName: province ?? null, wardName: ward?.fullName ?? null };
    });
  }
}

@Injectable()
export class ValidateOrderAddress {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly validator: AddressValidator,
  ) {}

  execute(auth: AuthContext, orderId: string, carrierCode: string | null): Promise<ValidationLog> {
    return this.tx.inTenant(auth, (t) => this.validator.validateOrder(t, auth, orderId, carrierCode));
  }
}

@Injectable()
export class GetAddressValidation {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: AddressRepository,
    private readonly service: OrderService,
  ) {}

  execute(auth: AuthContext, orderId: string): Promise<ValidationLog | null> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.service.view(t, auth, orderId))) throw notFound();
      return (await this.repo.latestLog(t, orderId)) ?? null;
    });
  }
}

@Injectable()
export class BrowseAdminUnits {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: AddressRepository,
  ) {}

  /** Provinces of the active dataset, or the wards of one province. */
  execute(auth: AuthContext, provinceCode?: string): Promise<{ dataset: DatasetInfo | null; items: { code: string; fullName: string }[] }> {
    return this.tx.inTenant(auth, async (t) => {
      const dataset = (await this.repo.activeDataset(t)) ?? null;
      if (!dataset) return { dataset, items: [] };
      const items = provinceCode ? await this.repo.wards(t, dataset.version, provinceCode) : await this.repo.provinces(t, dataset.version);
      return { dataset, items };
    });
  }
}
