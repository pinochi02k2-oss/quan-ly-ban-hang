import { createHmac } from 'node:crypto';
import { PiiCipher, type PiiField } from '../../application/pii';
import { SecretBox } from './secretbox';

/**
 * AES-256-GCM (SecretBox, AAD = tenant + field) and HMAC-SHA256 lookups with two independent keys.
 * Key rotation: the `v1.` prefix on ciphertext; a later phase moves to KMS-wrapped per-tenant keys.
 */
export class NodePiiCipher extends PiiCipher {
  private readonly box: SecretBox;
  private readonly hmacKey: Buffer;

  constructor(encryptionKeyBase64: string, hmacKeyBase64: string) {
    super();
    this.box = new SecretBox(encryptionKeyBase64);
    this.hmacKey = Buffer.from(hmacKeyBase64, 'base64');
    if (this.hmacKey.length !== 32) throw new Error('PII HMAC key must be 32 bytes');
    if (Buffer.from(encryptionKeyBase64, 'base64').equals(this.hmacKey)) throw new Error('PII encryption and HMAC keys must differ');
  }

  private static aad(tenantId: string, field: PiiField): string {
    return `pii:v1:${tenantId}:${field}`;
  }

  seal(tenantId: string, field: PiiField, plaintext: string): string {
    return this.box.seal(Buffer.from(plaintext, 'utf8'), NodePiiCipher.aad(tenantId, field));
  }

  open(tenantId: string, field: PiiField, sealed: string): string {
    return this.box.open(sealed, NodePiiCipher.aad(tenantId, field)).toString('utf8');
  }

  lookupHash(tenantId: string, kind: 'phone', normalizedValue: string): string {
    return createHmac('sha256', this.hmacKey).update(`${kind}:${tenantId}:${normalizedValue}`).digest('hex');
  }
}
