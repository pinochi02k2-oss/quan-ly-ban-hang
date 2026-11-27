/**
 * Vietnamese mobile numbers (assumption: sellers ship to mobile numbers only).
 * Accepts "0912 345 678", "091.234.5678", "+84 912345678", "84912345678" and normalizes to the
 * 10-digit national form "0912345678". Valid prefixes after 0: 3, 5, 7, 8, 9.
 * The normalized form is what gets encrypted and hashed, so every spelling finds the same customer.
 */
export function normalizeVnPhone(input: string): string | null {
  const compact = input.replace(/[\s.\-()]/g, '');
  const national = compact.startsWith('+84') ? `0${compact.slice(3)}` : /^84\d{9}$/.test(compact) ? `0${compact.slice(2)}` : compact;
  return /^0[35789]\d{8}$/.test(national) ? national : null;
}

/** "0912345678" → "091****678": enough for staff to recognize a customer in a list. */
export function maskPhone(normalized: string): string {
  return `${normalized.slice(0, 3)}****${normalized.slice(-3)}`;
}
