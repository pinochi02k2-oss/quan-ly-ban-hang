import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { AppError, invalid, notFound } from '../../../shared/application/errors';
import { PiiCipher } from '../../../shared/application/pii';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { nameWords } from '../domain/buyer-search';
import { maskPhone, normalizeVnPhone } from '../domain/phone';
import { holdCustomer } from './hold-customer';
import {
  CustomerRepository,
  type AddressRow,
  type AddressValidationStatus,
  type ConsentChannel,
  type ConsentPurpose,
  type ConsentRow,
  type CustomerRow,
  type CustomerStatus,
  type IdentityPlatform,
  type IdentityRow,
  type SealedPhone,
} from './ports';

const versionConflict = () => new AppError('PRECONDITION_FAILED', 'VERSION_CONFLICT', 'The resource was changed by someone else');

export interface IdentityView {
  id: string;
  platform: IdentityPlatform;
  platformUserId: string;
  displayName: string | null;
  createdAt: Date;
}

/** List view: the phone is masked; no address details. */
export interface CustomerSummary {
  id: string;
  displayName: string;
  phoneMasked: string | null;
  status: CustomerStatus;
  version: number;
  createdAt: Date;
  updatedAt: Date;
  identities: IdentityView[];
}

export interface AddressView {
  id: string;
  customerId: string;
  recipientName: string;
  phone: string;
  provinceCode: string;
  districtCode: string | null;
  wardCode: string;
  line: string;
  validationStatus: AddressValidationStatus;
  isDefault: boolean;
  status: CustomerStatus;
  version: number;
}

/** Detail view: clear phone and addresses. Each read is audited (customer.viewed). */
export interface CustomerDetail extends Omit<CustomerSummary, 'phoneMasked'> {
  phone: string | null;
  phoneMasked: string | null;
  note: string | null;
  addresses: AddressView[];
}

export interface NewAddressInput {
  recipientName: string;
  phone: string;
  provinceCode: string;
  districtCode: string | null;
  wardCode: string;
  line: string;
  isDefault: boolean;
}

export type AddressPatch = Partial<NewAddressInput> & { status?: CustomerStatus };

/** Encryption, hashing and decryption of customer PII in one place, so use cases stay readable. */
@Injectable()
export class CustomerPii {
  constructor(private readonly pii: PiiCipher) {}

  normalizeOrReject(phone: string): string {
    const n = normalizeVnPhone(phone);
    if (!n) throw invalid('INVALID_PHONE', { issues: [{ path: 'phone', message: 'not a Vietnamese mobile number, e.g. 0912345678' }] });
    return n;
  }

  sealPhone(tenantId: string, field: 'customer.phone' | 'address.phone', phone: string): SealedPhone {
    const n = this.normalizeOrReject(phone);
    return { enc: this.pii.seal(tenantId, field, n), hmac: this.pii.lookupHash(tenantId, 'phone', n) };
  }

  phoneLookup(tenantId: string, phone: string): string {
    return this.pii.lookupHash(tenantId, 'phone', this.normalizeOrReject(phone));
  }

  /** Reads what staff typed to find a buyer. Only a whole phone number can be looked up (400 INVALID_PHONE otherwise). */
  buyerSearch(tenantId: string, text: string): { phoneHmac: string } | { words: string[] } {
    const words = nameWords(text);
    return words ? { words } : { phoneHmac: this.phoneLookup(tenantId, text) };
  }

  sealLine(tenantId: string, line: string): string {
    return this.pii.seal(tenantId, 'address.line', line);
  }

  customerPhone(tenantId: string, row: CustomerRow): string | null {
    return row.phoneEnc ? this.pii.open(tenantId, 'customer.phone', row.phoneEnc) : null;
  }

  address(tenantId: string, a: AddressRow): AddressView {
    const { phoneEnc, lineEnc, ...rest } = a;
    return { ...rest, phone: this.pii.open(tenantId, 'address.phone', phoneEnc), line: this.pii.open(tenantId, 'address.line', lineEnc) };
  }
}

/**
 * Writes addresses of a customer inside the transaction of the caller, who holds the customer first, `alone`: a customer has one default
 * address at most, so two people who write addresses of the same customer have to come one after the other.
 */
@Injectable()
export class AddressBook {
  constructor(
    private readonly repo: CustomerRepository,
    private readonly pii: CustomerPii,
    private readonly audit: AuditLog,
  ) {}

  async add(t: Tx, auth: AuthContext, customerId: string, a: NewAddressInput): Promise<AddressView> {
    const phone = this.pii.sealPhone(auth.tenantId, 'address.phone', a.phone);
    // The first address becomes the default automatically.
    const isDefault = a.isDefault || (await this.repo.addressesFor(t, customerId)).every((x) => x.status === 'archived');
    if (isDefault) await this.repo.clearDefaultAddress(t, customerId);
    const id = await this.repo.addAddress(t, {
      tenantId: auth.tenantId,
      customerId,
      recipientName: a.recipientName,
      phone,
      provinceCode: a.provinceCode,
      districtCode: a.districtCode,
      wardCode: a.wardCode,
      lineEnc: this.pii.sealLine(auth.tenantId, a.line),
      isDefault,
    });
    await this.audit.record(t, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action: 'customer.address_added',
      entityType: 'customer_address',
      entityId: id,
      data: { customerId, provinceCode: a.provinceCode, wardCode: a.wardCode, isDefault },
    });
    return this.stored(t, auth, id);
  }

  async update(t: Tx, auth: AuthContext, id: string, expectedVersion: number, patch: AddressPatch): Promise<AddressView> {
    const { phone, line, ...plain } = patch;
    const before = await this.repo.getAddress(t, id);
    if (!before) throw notFound();
    const status = patch.status ?? before.status;
    // Archiving drops the default flag; an archived address cannot become the default.
    if (status === 'archived' && patch.isDefault) throw invalid('ARCHIVED_ADDRESS_CANNOT_BE_DEFAULT');
    const isDefault = status === 'archived' ? false : patch.isDefault;
    if (before.version !== expectedVersion) throw versionConflict();
    if (isDefault) await this.repo.clearDefaultAddress(t, before.customerId, id);
    const ok = await this.repo.updateAddress(t, id, expectedVersion, {
      ...plain,
      ...(isDefault === undefined ? {} : { isDefault }),
      ...(phone === undefined ? {} : { phone: this.pii.sealPhone(auth.tenantId, 'address.phone', phone) }),
      ...(line === undefined ? {} : { lineEnc: this.pii.sealLine(auth.tenantId, line) }),
    });
    if (!ok) throw versionConflict();
    await this.audit.record(t, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action: 'customer.address_updated',
      entityType: 'customer_address',
      entityId: id,
      data: { customerId: before.customerId, fields: Object.keys(patch) },
    });
    return this.stored(t, auth, id);
  }

  private async stored(t: Tx, auth: AuthContext, id: string): Promise<AddressView> {
    const a = await this.repo.getAddress(t, id);
    if (!a) throw notFound();
    return this.pii.address(auth.tenantId, a);
  }
}

const identityView = ({ id, platform, platformUserId, displayName, createdAt }: IdentityRow): IdentityView => ({ id, platform, platformUserId, displayName, createdAt });

async function loadDetail(tx: Tx, auth: AuthContext, repo: CustomerRepository, pii: CustomerPii, id: string): Promise<CustomerDetail> {
  const c = await repo.getCustomer(tx, id);
  if (!c) throw notFound();
  const phone = pii.customerPhone(auth.tenantId, c);
  const identities = (await repo.identitiesFor(tx, [id])).map(identityView);
  const addresses = (await repo.addressesFor(tx, id)).map((a) => pii.address(auth.tenantId, a));
  return {
    id: c.id,
    displayName: c.displayName,
    phone,
    phoneMasked: phone ? maskPhone(phone) : null,
    note: c.note,
    status: c.status,
    version: c.version,
    createdAt: c.createdAt,
    updatedAt: c.updatedAt,
    identities,
    addresses,
  };
}

@Injectable()
export class CreateCustomer {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: CustomerRepository,
    private readonly pii: CustomerPii,
    private readonly audit: AuditLog,
  ) {}

  execute(
    auth: AuthContext,
    p: { displayName: string; phone: string | null; note: string | null; identities: { platform: IdentityPlatform; platformUserId: string; displayName: string | null }[] },
  ): Promise<CustomerDetail> {
    const phone = p.phone === null ? null : this.pii.sealPhone(auth.tenantId, 'customer.phone', p.phone);
    return this.tx.inTenant(auth, async (t) => {
      const id = await this.repo.createCustomer(t, { tenantId: auth.tenantId, displayName: p.displayName, phone, note: p.note, createdBy: auth.userId });
      for (const i of p.identities) await this.repo.linkIdentity(t, { ...i, tenantId: auth.tenantId, customerId: id });
      // Never put PII in the audit log: record which fields exist, not their values.
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'customer.created',
        entityType: 'customer',
        entityId: id,
        data: { hasPhone: phone !== null, identities: p.identities.map((i) => i.platform) },
      });
      return loadDetail(t, auth, this.repo, this.pii, id);
    });
  }
}

@Injectable()
export class ListCustomers {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: CustomerRepository,
    private readonly pii: CustomerPii,
  ) {}

  execute(auth: AuthContext, p: { phone?: string; q?: string; status?: CustomerStatus; limit: number }): Promise<CustomerSummary[]> {
    const phoneHmac = p.phone === undefined ? undefined : this.pii.phoneLookup(auth.tenantId, p.phone);
    return this.tx.inTenant(auth, async (t) => {
      const rows = await this.repo.listCustomers(t, { phoneHmac, nameContains: p.q, status: p.status, limit: p.limit });
      const identities = await this.repo.identitiesFor(t, rows.map((r) => r.id));
      return rows.map((c) => {
        const phone = this.pii.customerPhone(auth.tenantId, c);
        return {
          id: c.id,
          displayName: c.displayName,
          phoneMasked: phone ? maskPhone(phone) : null,
          status: c.status,
          version: c.version,
          createdAt: c.createdAt,
          updatedAt: c.updatedAt,
          identities: identities.filter((i) => i.customerId === c.id).map(identityView),
        };
      });
    });
  }
}

@Injectable()
export class GetCustomer {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: CustomerRepository,
    private readonly pii: CustomerPii,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, id: string): Promise<CustomerDetail> {
    return this.tx.inTenant(auth, async (t) => {
      const detail = await loadDetail(t, auth, this.repo, this.pii, id);
      // Access to clear-text personal data is itself audited (SECURITY_AND_PRIVACY §2).
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'customer.viewed', entityType: 'customer', entityId: id, data: {} });
      return detail;
    });
  }
}

@Injectable()
export class UpdateCustomer {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: CustomerRepository,
    private readonly pii: CustomerPii,
    private readonly audit: AuditLog,
  ) {}

  execute(
    auth: AuthContext,
    id: string,
    expectedVersion: number,
    patch: { displayName?: string; phone?: string | null; note?: string | null; status?: CustomerStatus },
  ): Promise<CustomerDetail> {
    const phone = patch.phone === undefined || patch.phone === null ? patch.phone : this.pii.sealPhone(auth.tenantId, 'customer.phone', patch.phone);
    return this.tx.inTenant(auth, async (t) => {
      await holdCustomer(this.repo, t, id);
      if (!(await this.repo.updateCustomer(t, id, expectedVersion, { ...patch, phone }))) throw versionConflict();
      await this.audit.record(t, { tenantId: auth.tenantId, actorUserId: auth.userId, action: 'customer.updated', entityType: 'customer', entityId: id, data: { fields: Object.keys(patch) } });
      return loadDetail(t, auth, this.repo, this.pii, id);
    });
  }
}

@Injectable()
export class LinkCustomerIdentity {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: CustomerRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, customerId: string, p: { platform: IdentityPlatform; platformUserId: string; displayName: string | null }): Promise<IdentityView> {
    return this.tx.inTenant(auth, async (t) => {
      await holdCustomer(this.repo, t, customerId);
      const id = await this.repo.linkIdentity(t, { ...p, tenantId: auth.tenantId, customerId });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'customer.identity_linked',
        entityType: 'customer',
        entityId: customerId,
        data: { identityId: id, platform: p.platform },
      });
      const created = (await this.repo.identitiesFor(t, [customerId])).find((i) => i.id === id);
      if (!created) throw notFound();
      return identityView(created);
    });
  }
}

@Injectable()
export class AddCustomerAddress {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: CustomerRepository,
    private readonly book: AddressBook,
  ) {}

  execute(auth: AuthContext, customerId: string, a: NewAddressInput): Promise<AddressView> {
    return this.tx.inTenant(auth, async (t) => {
      await holdCustomer(this.repo, t, customerId, { alone: true });
      return this.book.add(t, auth, customerId, a);
    });
  }
}

@Injectable()
export class UpdateCustomerAddress {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: CustomerRepository,
    private readonly book: AddressBook,
  ) {}

  execute(auth: AuthContext, id: string, expectedVersion: number, patch: AddressPatch): Promise<AddressView> {
    return this.tx.inTenant(auth, async (t) => {
      const seen = await this.repo.getAddress(t, id);
      if (!seen) throw notFound();
      await holdCustomer(this.repo, t, seen.customerId, { alone: true });
      return this.book.update(t, auth, id, expectedVersion, patch);
    });
  }
}

export interface ConsentState {
  /** The latest decision per (purpose, channel); absent means never asked (treat as not granted). */
  current: { purpose: ConsentPurpose; channel: ConsentChannel; granted: boolean; noticeVersion: string; recordedAt: Date }[];
  history: ConsentRow[];
}

function consentState(history: ConsentRow[]): ConsentState {
  const seen = new Set<string>();
  const current: ConsentState['current'] = [];
  for (const c of history) {
    const k = `${c.purpose}:${c.channel}`;
    if (seen.has(k)) continue;
    seen.add(k);
    current.push({ purpose: c.purpose, channel: c.channel, granted: c.action === 'GRANTED', noticeVersion: c.noticeVersion, recordedAt: c.recordedAt });
  }
  return { current, history };
}

/** Records a consent decision (append-only). Messaging channels check the current state before sending (INTEGRATION_SPECIFICATION §7). */
@Injectable()
export class RecordConsent {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: CustomerRepository,
    private readonly audit: AuditLog,
  ) {}

  execute(
    auth: AuthContext,
    customerId: string,
    p: { purpose: ConsentPurpose; channel: ConsentChannel; action: 'GRANTED' | 'WITHDRAWN'; noticeVersion: string; evidenceRef: string | null },
  ): Promise<ConsentState> {
    return this.tx.inTenant(auth, async (t) => {
      // Alone: a message that is being sent is stored first, and one that comes later sees this consent (LOR-06).
      await holdCustomer(this.repo, t, customerId, { alone: true });
      const id = await this.repo.addConsent(t, { ...p, tenantId: auth.tenantId, customerId, recordedBy: auth.userId });
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'customer.consent_recorded',
        entityType: 'customer',
        entityId: customerId,
        data: { consentId: id, purpose: p.purpose, channel: p.channel, action: p.action, noticeVersion: p.noticeVersion },
      });
      return consentState(await this.repo.consentsFor(t, customerId));
    });
  }
}

@Injectable()
export class GetConsents {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: CustomerRepository,
  ) {}

  execute(auth: AuthContext, customerId: string): Promise<ConsentState> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.repo.getCustomer(t, customerId))) throw notFound();
      return consentState(await this.repo.consentsFor(t, customerId));
    });
  }
}
