import type { Tx } from '../../../shared/application/transaction';

export type CustomerStatus = 'active' | 'archived';
export type IdentityPlatform = 'FACEBOOK_PAGE' | 'TIKTOK' | 'MANUAL';
export type AddressValidationStatus = 'unverified' | 'valid' | 'invalid' | 'needs_review';
export type ConsentPurpose = 'ORDER_UPDATES' | 'MARKETING';
export type ConsentChannel = 'MESSENGER' | 'ZALO' | 'SMS' | 'PHONE' | 'EMAIL';

export interface ConsentRow {
  id: string;
  purpose: ConsentPurpose;
  channel: ConsentChannel;
  action: 'GRANTED' | 'WITHDRAWN';
  noticeVersion: string;
  evidenceRef: string | null;
  recordedBy: string;
  recordedAt: Date;
}

/** Rows as stored: PII only as ciphertext (`*Enc`) and lookup hashes. */
export interface CustomerRow {
  id: string;
  displayName: string;
  phoneEnc: string | null;
  note: string | null;
  status: CustomerStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
}

export interface IdentityRow {
  id: string;
  customerId: string;
  platform: IdentityPlatform;
  platformUserId: string;
  displayName: string | null;
  createdAt: Date;
}

export interface AddressRow {
  id: string;
  customerId: string;
  recipientName: string;
  phoneEnc: string;
  provinceCode: string;
  districtCode: string | null;
  wardCode: string;
  lineEnc: string;
  validationStatus: AddressValidationStatus;
  isDefault: boolean;
  status: CustomerStatus;
  version: number;
}

export interface SealedPhone {
  enc: string;
  hmac: string;
}

export interface NewAddressRow {
  recipientName: string;
  phone: SealedPhone;
  provinceCode: string;
  districtCode: string | null;
  wardCode: string;
  lineEnc: string;
  isDefault: boolean;
}

export abstract class CustomerRepository {
  abstract createCustomer(tx: Tx, p: { tenantId: string; displayName: string; phone: SealedPhone | null; note: string | null; createdBy: string | null }): Promise<string>;
  /** A customer known by a platform account, both stored together. Undefined when somebody else has linked this account, also just now. */
  abstract createFromPlatform(tx: Tx, p: { tenantId: string; displayName: string; platform: IdentityPlatform; platformUserId: string; createdBy: string | null }): Promise<string | undefined>;
  /**
   * Holds the customer until the transaction ends, so that an erasure waits for it (use `holdCustomer`). With `alone`, everybody else who
   * holds them `alone` waits as well: consent and the messages that depend on it (ADR-023 §2), and whoever writes one of their addresses,
   * because only one can be the default. New orders do not wait.
   */
  abstract hold(tx: Tx, id: string, alone?: boolean): Promise<{ erased: boolean } | undefined>;
  /** The customers these platform accounts are linked to in this shop, held as by `hold`; one who has just been erased is left out. */
  abstract holdByIdentities(tx: Tx, identities: readonly { platform: IdentityPlatform; platformUserId: string }[]): Promise<string[]>;
  /** Whom this platform account is linked to; an erasure ends that. Holds nobody: for showing only. */
  abstract findByIdentity(tx: Tx, identity: { platform: IdentityPlatform; platformUserId: string }): Promise<string | undefined>;
  abstract getCustomer(tx: Tx, id: string): Promise<CustomerRow | undefined>;
  abstract listCustomers(tx: Tx, p: { phoneHmac?: string; nameContains?: string; status?: CustomerStatus; limit: number }): Promise<CustomerRow[]>;
  /** `phone: null` clears it; `undefined` keeps it. Returns false on a version mismatch. */
  abstract updateCustomer(
    tx: Tx,
    id: string,
    expectedVersion: number,
    patch: { displayName?: string; phone?: SealedPhone | null; note?: string | null; status?: CustomerStatus },
  ): Promise<boolean>;

  /** Throws a conflict when the platform account is already linked to a customer of this shop. */
  abstract linkIdentity(tx: Tx, p: { tenantId: string; customerId: string; platform: IdentityPlatform; platformUserId: string; displayName: string | null }): Promise<string>;
  abstract identitiesFor(tx: Tx, customerIds: string[]): Promise<IdentityRow[]>;

  abstract addAddress(tx: Tx, p: NewAddressRow & { tenantId: string; customerId: string }): Promise<string>;
  abstract getAddress(tx: Tx, id: string): Promise<AddressRow | undefined>;
  abstract addressesFor(tx: Tx, customerId: string): Promise<AddressRow[]>;
  /** Unsets (and version-bumps) the default address of the customer, except `exceptId`. */
  abstract clearDefaultAddress(tx: Tx, customerId: string, exceptId?: string): Promise<void>;
  /** Append-only (consent_records has no UPDATE/DELETE grant). */
  abstract addConsent(tx: Tx, p: Omit<ConsentRow, 'id' | 'recordedAt'> & { tenantId: string; customerId: string }): Promise<string>;
  /** Newest first. */
  abstract consentsFor(tx: Tx, customerId: string): Promise<ConsentRow[]>;
  abstract updateAddress(
    tx: Tx,
    id: string,
    expectedVersion: number,
    patch: Partial<Omit<NewAddressRow, 'phone'>> & { phone?: SealedPhone; status?: CustomerStatus },
  ): Promise<boolean>;
}
