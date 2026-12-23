/** Masks personal data in free text: before it leaves the system (ADR-009) and before an error text is stored (ADR-022 WO-1). */

/** Vietnamese mobile numbers (0xxxxxxxxx, +84…, 84…, with spaces, dots or dashes), e-mail addresses, long digit runs (account numbers). */
const PHONE = /(?<!\d)(?:\+?84|0)(?:[\s.-]?\d){9}(?!\d)/g;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/g;
const LONG_DIGITS = /(?<!\d)\d{8,19}(?!\d)/g;

export interface Masked {
  text: string;
  masked: number;
}

/**
 * Replaces personal data with placeholders. Known names (the commenter's display name, the customer's
 * name) are replaced case-insensitively. The original text never reaches a provider.
 */
export function maskPii(text: string, opts: { names?: readonly string[] } = {}): Masked {
  let masked = 0;
  const swap = (re: RegExp, token: string) => (s: string) =>
    s.replace(re, () => {
      masked++;
      return token;
    });
  let out = swap(EMAIL, '[EMAIL]')(text);
  out = swap(PHONE, '[SĐT]')(out);
  out = swap(LONG_DIGITS, '[SỐ]')(out);
  for (const name of opts.names ?? []) {
    const n = name.trim();
    if (n.length < 2) continue;
    const re = new RegExp(n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'), 'giu');
    out = swap(re, '[TÊN]')(out);
  }
  return { text: out, masked };
}
