import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { judgeAddress, type AddressReason, type AddressResult } from '../domain/address-judgement';
import { OrderService, type TenantRef } from './order-service';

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
  abstract provinceExists(tx: Tx, version: string, code: string): Promise<boolean>;
  abstract wardProvince(tx: Tx, version: string, wardCode: string): Promise<string | null>;
  abstract carrierMapped(tx: Tx, carrierCode: string, version: string, wardCode: string): Promise<boolean>;
  abstract unitNames(tx: Tx, version: string, provinceCode: string, wardCode: string): Promise<{ province: string | null; ward: string | null }>;
  abstract insertLog(tx: Tx, l: Omit<ValidationLog, 'id' | 'validatedAt'> & { tenantId: string }): Promise<ValidationLog>;
  abstract latestLog(tx: Tx, orderId: string): Promise<ValidationLog | undefined>;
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

  async validateOrder(tx: Tx, auth: TenantRef, orderId: string, p: { runId?: string | null; carrierCode?: string | null } = {}): Promise<ValidationLog> {
    const j = await this.judgeOrder(tx, auth, orderId, p.carrierCode ?? null);
    return this.repo.insertLog(tx, {
      tenantId: auth.tenantId,
      orderId,
      orderVersion: j.orderVersion,
      runId: p.runId ?? null,
      datasetVersion: j.datasetVersion,
      carrierCode: p.carrierCode ?? null,
      result: j.result,
      reasons: j.reasons,
    });
  }

  /** The same judgement without writing a log (staleness checks recompute it repeatedly). */
  async judgeOrder(
    tx: Tx,
    auth: TenantRef,
    orderId: string,
    carrierCode: string | null = null,
  ): Promise<{ result: AddressResult; reasons: AddressReason[]; datasetVersion: string | null; orderVersion: number; provinceName: string | null; wardName: string | null }> {
    const order = await this.service.view(tx, auth, orderId);
    if (!order) throw notFound();
    const dataset = await this.repo.activeDataset(tx);
    const a = order.shipTo;
    const facts = {
      datasetVersion: dataset?.version ?? null,
      provinceKnown: Boolean(dataset && a && (await this.repo.provinceExists(tx, dataset.version, a.provinceCode))),
      wardProvinceCode: dataset && a ? await this.repo.wardProvince(tx, dataset.version, a.wardCode) : null,
      ...(carrierCode && dataset && a ? { carrierMapped: await this.repo.carrierMapped(tx, carrierCode, dataset.version, a.wardCode) } : {}),
    };
    const judged = judgeAddress(a ? { provinceCode: a.provinceCode, districtCode: a.districtCode, wardCode: a.wardCode, line: a.line } : null, facts);
    const names = dataset && a ? await this.repo.unitNames(tx, dataset.version, a.provinceCode, a.wardCode) : { province: null, ward: null };
    return { ...judged, datasetVersion: dataset?.version ?? null, orderVersion: order.version, provinceName: names.province, wardName: names.ward };
  }
}

@Injectable()
export class ValidateOrderAddress {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly validator: AddressValidator,
  ) {}

  execute(auth: AuthContext, orderId: string, carrierCode: string | null): Promise<ValidationLog> {
    return this.tx.inTenant(auth, (t) => this.validator.validateOrder(t, auth, orderId, { carrierCode }));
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
