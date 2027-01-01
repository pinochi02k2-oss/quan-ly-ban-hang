/**
 * A file that a person hands in as evidence (ADR-016 H-6; founder decision 11.B.9 Q5 as amended): PNG, JPEG or PDF, at most 2 MB, so
 * that the API-wide body limit of 3 MB (SR-05) stays. Pure.
 */
export const EVIDENCE_MAX_BYTES = 2 * 1024 * 1024;
export const EVIDENCE_TYPES = Object.freeze({ 'image/png': 'png', 'image/jpeg': 'jpg', 'application/pdf': 'pdf' } as const);
export type EvidenceType = keyof typeof EVIDENCE_TYPES;

/** The file's first bytes must match its declared type (a renamed file is refused). */
export function evidenceMatchesType(bytes: Buffer, type: EvidenceType): boolean {
  if (type === 'image/png') return bytes.subarray(0, 8).equals(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]));
  if (type === 'image/jpeg') return bytes.length >= 3 && bytes[0] === 0xff && bytes[1] === 0xd8 && bytes[2] === 0xff;
  return bytes.subarray(0, 5).toString('latin1') === '%PDF-';
}
