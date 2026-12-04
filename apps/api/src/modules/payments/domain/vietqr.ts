import type { Money } from '../../../shared/domain/money';

/**
 * VietQR payload (FR-PAY-2): an EMVCo Merchant-Presented QR string, NAPAS "VietQR" profile.
 * Readiness: DOCUMENTED. The structure follows the public EMVCo MPM spec and NAPAS VietQR guides;
 * the exact NAPAS spec version is unverified, so payloads must be checked in at least 3 banking
 * apps before go-live (INTEGRATION_SPECIFICATION §5). Pure: no I/O.
 *
 *   00 "01"                 payload format indicator
 *   01 "12"                 dynamic QR (has an amount)
 *   38                      merchant account information (VietQR)
 *      00 "A000000727"      NAPAS GUID
 *      01                   beneficiary: 00 acquirer BIN (6 digits), 01 account number
 *      02 "QRIBFTTA"        service: transfer to account
 *   53 "704"                currency VND
 *   54 amount               whole đồng, digits only
 *   58 "VN"                 country
 *   62                      additional data: 08 purpose = "LSC <orderRef>"
 *   63 CRC                  CRC-16/CCITT-FALSE over everything including "6304"
 */

const tlv = (id: string, value: string): string => {
  if (value.length > 99) throw new Error(`EMV field ${id} too long`);
  return `${id}${String(value.length).padStart(2, '0')}${value}`;
};

/** CRC-16/CCITT-FALSE: poly 0x1021, init 0xFFFF, no reflection, no final xor. "123456789" → 29B1. */
export function crc16ccitt(input: string): string {
  let crc = 0xffff;
  for (const byte of Buffer.from(input, 'utf8')) {
    crc ^= byte << 8;
    for (let i = 0; i < 8; i++) crc = crc & 0x8000 ? ((crc << 1) ^ 0x1021) & 0xffff : (crc << 1) & 0xffff;
  }
  return crc.toString(16).toUpperCase().padStart(4, '0');
}

export interface VietQrInput {
  bankBin: string;
  accountNumber: string;
  amount: Money;
  /** Shown in the transfer description; the reconciler looks for it. ASCII only. */
  purpose: string;
}

export function vietQrPayload(p: VietQrInput): string {
  if (!/^\d{6}$/.test(p.bankBin)) throw new Error('bank BIN must be 6 digits');
  if (!/^\d{6,19}$/.test(p.accountNumber)) throw new Error('account number must be 6–19 digits');
  if (!p.amount.isPositive()) throw new Error('amount must be positive');
  if (!/^[A-Za-z0-9 ]{1,25}$/.test(p.purpose)) throw new Error('purpose must be 1–25 ASCII letters, digits or spaces');
  const beneficiary = tlv('00', p.bankBin) + tlv('01', p.accountNumber);
  const merchant = tlv('00', 'A000000727') + tlv('01', beneficiary) + tlv('02', 'QRIBFTTA');
  const body = tlv('00', '01') + tlv('01', '12') + tlv('38', merchant) + tlv('53', '704') + tlv('54', p.amount.toString()) + tlv('58', 'VN') + tlv('62', tlv('08', p.purpose)) + '6304';
  return body + crc16ccitt(body);
}

/** Parses top-level (or nested) EMV TLV fields; used by tests and to validate payloads. */
export function parseTlv(s: string): Map<string, string> {
  const out = new Map<string, string>();
  let i = 0;
  while (i < s.length) {
    const id = s.slice(i, i + 2);
    const len = Number(s.slice(i + 2, i + 4));
    if (!/^\d{2}$/.test(id) || !Number.isInteger(len) || i + 4 + len > s.length) throw new Error(`malformed TLV at ${i}`);
    out.set(id, s.slice(i + 4, i + 4 + len));
    i += 4 + len;
  }
  return out;
}

/**
 * The order reference customers put in transfer descriptions ("LSC 3F2A9C01B4"): the first 10 hex
 * digits of the order id. Unique enough per shop; a collision is resolved as a MISMATCH, not a guess.
 */
export function orderRef(orderId: string): string {
  return orderId.replace(/-/g, '').slice(0, 10).toUpperCase();
}

/** Finds "LSC <ref>" in a bank description, tolerant of the spacing banks remove or add. */
export function findOrderRef(description: string): string | null {
  const m = /LSC[\s._-]*([0-9A-F]{10})(?![0-9A-F])/i.exec(description);
  return m ? m[1]!.toUpperCase() : null;
}
