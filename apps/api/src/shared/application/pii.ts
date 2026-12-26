/**
 * Column-level protection for personal data (SECURITY_AND_PRIVACY §2).
 * - `seal`/`open`: authenticated encryption bound to the tenant and the field, so ciphertext copied
 *   to another shop or another column does not decrypt.
 * - `lookupHash`: a keyed, tenant-bound hash for exact-match search (e.g. "find by phone") without
 *   storing the value. The same phone number hashes differently in two shops.
 * Only use cases that need the clear value call `open`.
 */
export type PiiField = 'customer.phone' | 'address.phone' | 'address.line' | 'order.ship_address' | 'order_change.content' | 'export.row' | 'shipping.pickup' | 'message.body';

export abstract class PiiCipher {
  abstract seal(tenantId: string, field: PiiField, plaintext: string): string;
  /** Throws if the ciphertext was tampered with or belongs to another tenant or field. */
  abstract open(tenantId: string, field: PiiField, sealed: string): string;
  abstract lookupHash(tenantId: string, kind: 'phone', normalizedValue: string): string;
}
