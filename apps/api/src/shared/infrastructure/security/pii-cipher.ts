import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';
import { PiiCipher, type PiiField } from '../../application/pii';
import { SecretBox } from './secretbox';

/** What the cipher needs from the key ring (ADR-014): the tenant's active data key and its older ones. */
export interface DataKeys {
  active(tenantId: string): { id: string; key: Buffer } | undefined;
  key(tenantId: string, keyId: string): Buffer | undefined;
}

/**
 * AES-256-GCM with AAD = tenant + field (+ key id), and HMAC-SHA256 lookups with an independent key.
 * - v2.<keyId>.<iv>.<tag>.<ct>: sealed with the tenant's data key (envelope encryption, ADR-014).
 * - v1.<iv>.<tag>.<ct>: the legacy static key; still opened, and written only when no data key is loaded
 *   (outside a tenant transaction). The re-encryption job moves v1 to v2.
 */
export class NodePiiCipher extends PiiCipher {
  private readonly legacy: SecretBox;
  private readonly hmacKey: Buffer;

  constructor(
    encryptionKeyBase64: string,
    hmacKeyBase64: string,
    private readonly keys?: DataKeys,
  ) {
    super();
    this.legacy = new SecretBox(encryptionKeyBase64);
    this.hmacKey = Buffer.from(hmacKeyBase64, 'base64');
    if (this.hmacKey.length !== 32) throw new Error('PII HMAC key must be 32 bytes');
    if (Buffer.from(encryptionKeyBase64, 'base64').equals(this.hmacKey)) throw new Error('PII encryption and HMAC keys must differ');
  }

  private static aadV1(tenantId: string, field: PiiField): string {
    return `pii:v1:${tenantId}:${field}`;
  }

  private static aadV2(tenantId: string, field: PiiField, keyId: string): string {
    return `pii:v2:${tenantId}:${field}:${keyId}`;
  }

  seal(tenantId: string, field: PiiField, plaintext: string): string {
    const k = this.keys?.active(tenantId);
    if (!k) return this.legacy.seal(Buffer.from(plaintext, 'utf8'), NodePiiCipher.aadV1(tenantId, field));
    const iv = randomBytes(12);
    const c = createCipheriv('aes-256-gcm', k.key, iv);
    c.setAAD(Buffer.from(NodePiiCipher.aadV2(tenantId, field, k.id)));
    const ct = Buffer.concat([c.update(Buffer.from(plaintext, 'utf8')), c.final()]);
    return ['v2', k.id, iv.toString('base64url'), c.getAuthTag().toString('base64url'), ct.toString('base64url')].join('.');
  }

  open(tenantId: string, field: PiiField, sealed: string): string {
    if (sealed.startsWith('v1.')) return this.legacy.open(sealed, NodePiiCipher.aadV1(tenantId, field)).toString('utf8');
    const [v, keyId, iv, tag, ct] = sealed.split('.');
    if (v !== 'v2' || !keyId || !iv || !tag || ct === undefined) throw new Error('unsupported ciphertext format');
    const key = this.keys?.key(tenantId, keyId);
    if (!key) throw new Error('data key not available for this tenant');
    const d = createDecipheriv('aes-256-gcm', key, Buffer.from(iv, 'base64url'));
    d.setAAD(Buffer.from(NodePiiCipher.aadV2(tenantId, field, keyId)));
    d.setAuthTag(Buffer.from(tag, 'base64url'));
    return Buffer.concat([d.update(Buffer.from(ct, 'base64url')), d.final()]).toString('utf8');
  }

  /** The data key a ciphertext was sealed with (null for legacy v1). */
  static keyIdOf(sealed: string): string | null {
    return sealed.startsWith('v2.') ? (sealed.split('.')[1] ?? null) : null;
  }

  lookupHash(tenantId: string, kind: 'phone', normalizedValue: string): string {
    return createHmac('sha256', this.hmacKey).update(`${kind}:${tenantId}:${normalizedValue}`).digest('hex');
  }
}
