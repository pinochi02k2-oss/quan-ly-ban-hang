/**
 * Free-text notes that end up in the audit log or in shared records (a resolution, a risk reason, a review
 * note) must not carry a buyer's contact data (SECURITY_AND_PRIVACY §2: the audit log holds references, never
 * PII). Pure. Conservative on purpose: a phone number, an e-mail address or a long digit run (an account
 * number) is refused, and the person rewrites the note without it.
 */
const PHONE = /(?:\+?84|0)(?:[\s.-]?\d){8,10}\b/;
const EMAIL = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}/;
const LONG_DIGITS = /\d(?:[\s.-]?\d){8,}/;

export function containsContactData(text: string): boolean {
  return PHONE.test(text) || EMAIL.test(text) || LONG_DIGITS.test(text);
}
