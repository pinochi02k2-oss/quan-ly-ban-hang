/** The evidence file of a resolution (PNG, JPEG or PDF, 2 MB) as the browser checks and encodes it. The API checks it again. */
export const EVIDENCE_TYPES = ['image/png', 'image/jpeg', 'application/pdf'] as const;
export const EVIDENCE_MAX_BYTES = 2 * 1024 * 1024;

export type EvidenceCheck = { ok: true } | { ok: false; code: 'EVIDENCE_TYPE' | 'EVIDENCE_SIZE' | 'EVIDENCE_EMPTY' };

export function checkEvidence(file: { type: string; size: number }): EvidenceCheck {
  if (!(EVIDENCE_TYPES as readonly string[]).includes(file.type)) return { ok: false, code: 'EVIDENCE_TYPE' };
  if (file.size <= 0) return { ok: false, code: 'EVIDENCE_EMPTY' };
  if (file.size > EVIDENCE_MAX_BYTES) return { ok: false, code: 'EVIDENCE_SIZE' };
  return { ok: true };
}

export const isTotpCode = (s: string): boolean => /^\d{6}$/.test(s);

const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
/** The same shape the API accepts for `evidence`; used by the BFF routes before they forward it. */
export function isEvidenceBody(ev: unknown): ev is { contentType: string; base64: string } {
  if (!ev || typeof ev !== 'object') return false;
  const e = ev as { contentType?: unknown; base64?: unknown };
  return (
    typeof e.contentType === 'string' &&
    (EVIDENCE_TYPES as readonly string[]).includes(e.contentType) &&
    typeof e.base64 === 'string' &&
    e.base64.length >= 4 &&
    e.base64.length <= 2_800_000 &&
    e.base64.length % 4 === 0 &&
    BASE64.test(e.base64)
  );
}

export function toBase64(buf: ArrayBuffer): string {
  let s = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}
