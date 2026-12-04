import type { Response } from 'express';
import { AppError } from '../application/errors';

/**
 * Optimistic concurrency (API_SPECIFICATION §1): mutable resources return `ETag: "<version>"`,
 * updates must send `If-Match: "<version>"`. Missing → 428, mismatch → 412 (raised by the use case).
 */
export function requireIfMatch(header: string | undefined): number {
  const m = header ? /^(?:W\/)?"?(\d{1,9})"?$/.exec(header.trim()) : null;
  if (!m) throw new AppError('PRECONDITION_REQUIRED', 'PRECONDITION_REQUIRED', 'If-Match header with the current version is required');
  return Number(m[1]);
}

export function setEtag(res: Response, version: number): void {
  res.setHeader('ETag', `"${version}"`);
}
