import { createHash } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import { receiveEvidence, verifyEvidence } from '../src/shared/application/evidence';
import { EVIDENCE_MAX_BYTES, type EvidenceType } from '../src/shared/domain/evidence';

const FILES: Record<EvidenceType, Buffer> = {
  'image/png': Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1]),
  'image/jpeg': Buffer.from([0xff, 0xd8, 0xff, 1]),
  'application/pdf': Buffer.from('%PDF-1.4'),
};
const TYPES = Object.keys(FILES) as EvidenceType[];
const EXTENSION: Record<EvidenceType, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'application/pdf': 'pdf' };
const sha = (b: Buffer) => createHash('sha256').update(b).digest('hex');
const handIn = (contentType: EvidenceType, bytes: Buffer) => receiveEvidence({ contentType, base64: bytes.toString('base64') });

/** H-6 (CHG-31): a file that a person hands in as evidence, for a hold, a late waybill, the outcome of a sending and a cancellation. */
describe('CHG-31 evidence files', () => {
  it('takes a PNG, a JPEG and a PDF for what they are, and nothing under a wrong name', () => {
    for (const declared of TYPES)
      for (const real of TYPES) {
        if (declared === real) expect(handIn(real, FILES[real])).toEqual({ bytes: FILES[real], contentType: real, extension: EXTENSION[real], sha256: sha(FILES[real]) });
        else expect(() => handIn(declared, FILES[real]), `${real} as ${declared}`).toThrow(expect.objectContaining({ kind: 'VALIDATION', code: 'EVIDENCE_TYPE_MISMATCH' }));
      }
  });

  it('looks at every byte that a type begins with', () => {
    for (const [type, begins] of [['image/png', 8], ['image/jpeg', 3], ['application/pdf', 5]] as const)
      for (let i = 0; i < begins; i++) {
        const bytes = Buffer.from(FILES[type]);
        bytes[i] = bytes[i]! ^ 1;
        expect(() => handIn(type, bytes), `${type}, byte ${i}`).toThrow(expect.objectContaining({ code: 'EVIDENCE_TYPE_MISMATCH' }));
      }
  });

  it('takes at most 2 MB, and no empty file', () => {
    const pdf = (size: number) => Buffer.concat([FILES['application/pdf'], Buffer.alloc(size - FILES['application/pdf'].length)]);
    expect(handIn('application/pdf', pdf(EVIDENCE_MAX_BYTES)).bytes.length).toBe(2 * 1024 * 1024);
    for (const bytes of [pdf(EVIDENCE_MAX_BYTES + 1), Buffer.alloc(0)]) expect(() => handIn('application/pdf', bytes)).toThrow(expect.objectContaining({ code: 'EVIDENCE_SIZE' }));
  });

  it('hands a stored file out only when it is the one that was handed in', () => {
    for (const type of TYPES) {
      const bytes = FILES[type];
      const key = `t/x/${sha(bytes)}.${EXTENSION[type]}`;
      expect(verifyEvidence({ key, bytes }, sha(bytes), 'event 1')).toEqual({ bytes, contentType: type, extension: EXTENSION[type], sha256: sha(bytes) });
      expect(() => verifyEvidence({ key, bytes: undefined }, sha(bytes), 'event 1')).toThrow('EVIDENCE_UNAVAILABLE (event 1)');
      expect(() => verifyEvidence({ key: 't/x/file.html', bytes }, sha(bytes), 'event 1')).toThrow('EVIDENCE_UNAVAILABLE (event 1)');
      const other = Buffer.concat([bytes, Buffer.from('x')]);
      expect(() => verifyEvidence({ key, bytes: other }, sha(bytes), 'event 1')).toThrow('EVIDENCE_CORRUPT (event 1)');
      const renamed = Buffer.from('<html>');
      expect(() => verifyEvidence({ key, bytes: renamed }, sha(renamed), 'event 1')).toThrow('EVIDENCE_CORRUPT (event 1)');
    }
  });
});
