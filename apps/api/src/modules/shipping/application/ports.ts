import type { Tx } from '../../../shared/application/transaction';
import type { CarrierCapabilities, CarrierCode, CarrierCreateResult, CarrierLookupResult, CarrierOrderDraft, DraftIssue } from '../domain/carrier';

export interface ShippingAccountRow {
  id: string;
  carrierCode: CarrierCode;
  displayName: string;
  isSimulated: boolean;
  status: 'active' | 'disabled';
  pickupProvince: string;
  pickupWard: string;
  defaultService: string;
  createdAt: Date;
}

export interface Pickup {
  name: string;
  phone: string;
  addressLine: string;
  provinceCode: string;
  wardCode: string;
}

export type SimFaultKind = 'TIMEOUT_AFTER_CREATE' | 'TIMEOUT_BEFORE_CREATE' | 'HTTP_5XX' | 'REJECT' | 'MALFORMED' | 'COD_MISMATCH' | 'LOOKUP_UNAVAILABLE';

export abstract class ShippingAccountRepository {
  abstract insert(tx: Tx, p: { tenantId: string; carrierCode: CarrierCode; displayName: string; isSimulated: boolean; pickupEnc: string; pickupProvince: string; pickupWard: string; defaultService: string; createdBy: string }): Promise<string | undefined>;
  /** (insert: undefined when the shop already has an account of that carrier with that name) */
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<ShippingAccountRow | undefined>;
  abstract list(tx: Tx): Promise<ShippingAccountRow[]>;
  abstract disable(tx: Tx, id: string): Promise<void>;
  abstract readiness(tx: Tx, provider: string): Promise<string | undefined>;
  abstract queueFaults(tx: Tx, tenantId: string, accountId: string, kinds: SimFaultKind[]): Promise<void>;
}

/** Which account a carrier call is for. Adapters resolve credentials (real) or state (simulator) from it. */
export interface CarrierContext {
  tenantId: string;
  account: ShippingAccountRow;
}

/**
 * The carrier port (INTEGRATION_SPECIFICATION §3). `createOrder` may only be called by the submission
 * use case (an architecture rule enforces it, ORDER_APPROVAL §7 layer 4). Calls are made outside any
 * database transaction: the caller records its intent first ("write before call").
 */
export abstract class CarrierAdapter {
  abstract readonly carrier: CarrierCode;
  abstract readonly simulated: boolean;
  abstract readonly capabilities: CarrierCapabilities;
  abstract validate(draft: CarrierOrderDraft): DraftIssue[];
  abstract createOrder(ctx: CarrierContext, draft: CarrierOrderDraft): Promise<CarrierCreateResult>;
  abstract findByClientCode(ctx: CarrierContext, clientOrderCode: string): Promise<CarrierLookupResult>;
}

/** Picks the adapter for an account: the simulator for a simulated account; a real adapter only once verified. */
export abstract class CarrierAdapters {
  /** Undefined when no adapter is bound for that account (e.g. a real carrier before 8.7). */
  abstract for(account: ShippingAccountRow): CarrierAdapter | undefined;
}
