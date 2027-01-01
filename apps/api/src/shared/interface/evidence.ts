import { StreamableFile } from '@nestjs/common';
import type { Response } from 'express';
import { z } from 'zod';
import type { EvidenceFile } from '../application/evidence';
import type { EvidenceType } from '../domain/evidence';

/** An evidence file in a body: PNG, JPEG or PDF, base64, at most 2 MB. */
export const evidenceBody = z
  .object({
    contentType: z.enum(['image/png', 'image/jpeg', 'application/pdf'] satisfies EvidenceType[]),
    base64: z.string().min(4).max(2_800_000).regex(/^[A-Za-z0-9+/]+={0,2}$/).refine((s) => s.length % 4 === 0, 'base64 length'),
  })
  .strict();

/** An evidence file as an attachment, with its digest. No cache keeps it and no browser guesses its type, as with every answer (`bootstrap.ts`). */
export function sendEvidence(res: Response, file: EvidenceFile, name: string): StreamableFile {
  res.setHeader('X-Content-SHA256', file.sha256);
  return new StreamableFile(file.bytes, { type: file.contentType, disposition: `attachment; filename="${name}.${file.extension}"`, length: file.bytes.length });
}
