import { createHash } from 'node:crypto';
import { EVIDENCE_MAX_BYTES, EVIDENCE_TYPES, evidenceMatchesType, type EvidenceType } from '../domain/evidence';
import { invalid } from './errors';

export interface EvidenceInput {
  contentType: EvidenceType;
  base64: string;
}

export interface EvidenceFile {
  bytes: Buffer;
  contentType: EvidenceType;
  extension: string;
  sha256: string;
}

const fileOf = (bytes: Buffer, contentType: EvidenceType): EvidenceFile => ({ bytes, contentType, extension: EVIDENCE_TYPES[contentType], sha256: createHash('sha256').update(bytes).digest('hex') });

/** Checks a file that a person hands in. Before the transaction, so that a wrong file locks nothing. */
export function receiveEvidence({ contentType, base64 }: EvidenceInput): EvidenceFile {
  const bytes = Buffer.from(base64, 'base64');
  if (bytes.length === 0 || bytes.length > EVIDENCE_MAX_BYTES) throw invalid('EVIDENCE_SIZE', { maxBytes: EVIDENCE_MAX_BYTES });
  if (!evidenceMatchesType(bytes, contentType)) throw invalid('EVIDENCE_TYPE_MISMATCH', { contentType });
  return fileOf(bytes, contentType);
}

/** Checks a stored file before it is handed out: it has to be the one that was handed in. `of` names it for the error log. */
export function verifyEvidence(stored: { key: string; bytes: Buffer | undefined }, sha256: string, of: string): EvidenceFile {
  const type = (Object.keys(EVIDENCE_TYPES) as EvidenceType[]).find((t) => stored.key.endsWith(`.${EVIDENCE_TYPES[t]}`));
  if (!stored.bytes || !type) throw new Error(`EVIDENCE_UNAVAILABLE (${of})`);
  const file = fileOf(stored.bytes, type);
  if (file.sha256 !== sha256 || !evidenceMatchesType(file.bytes, type)) throw new Error(`EVIDENCE_CORRUPT (${of})`);
  return file;
}
