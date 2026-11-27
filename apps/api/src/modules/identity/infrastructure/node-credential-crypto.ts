import { Inject, Injectable } from '@nestjs/common';
import { APP_CONFIG, type AppConfig } from '../../../config';
import { burnPasswordCheck, verifyPassword } from '../../../shared/infrastructure/security/password';
import { SecretBox } from '../../../shared/infrastructure/security/secretbox';
import { base32Encode, generateTotpSecret, otpauthUrl, verifyTotp } from '../../../shared/infrastructure/security/totp';
import { CredentialCrypto } from '../application/ports';

const TOTP_ISSUER = 'LSC Platform';

@Injectable()
export class NodeCredentialCrypto extends CredentialCrypto {
  private readonly box: SecretBox;

  constructor(@Inject(APP_CONFIG) config: AppConfig) {
    super();
    this.box = new SecretBox(config.TOTP_ENCRYPTION_KEY);
  }

  verifyPassword(password: string, hash: string): Promise<boolean> {
    return verifyPassword(password, hash);
  }

  burnPasswordCheck(password: string): Promise<void> {
    return burnPasswordCheck(password);
  }

  generateTotpSecret(): Uint8Array {
    return generateTotpSecret();
  }

  sealTotpSecret(secret: Uint8Array, userId: string): string {
    return this.box.seal(Buffer.from(secret), `totp:${userId}`);
  }

  openTotpSecret(sealed: string, userId: string): Uint8Array {
    return this.box.open(sealed, `totp:${userId}`);
  }

  verifyTotp(secret: Uint8Array, code: string, nowMs: number): number | null {
    return verifyTotp(Buffer.from(secret), code, nowMs);
  }

  encodeTotpSecret(secret: Uint8Array): string {
    return base32Encode(Buffer.from(secret));
  }

  otpauthUrl(secret: Uint8Array, accountName: string): string {
    return otpauthUrl(Buffer.from(secret), accountName, TOTP_ISSUER);
  }
}
