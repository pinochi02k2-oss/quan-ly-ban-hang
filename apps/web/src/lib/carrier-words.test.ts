import { describe, expect, it } from 'vitest';
import { carrierCodeText } from './carrier-words';

describe('ONE-75, ONE-76 why a carrier row has no clear result', () => {
  it('the four codes of a lookup that could not be done are said in words; a code of the carrier and a typed reason stay', () => {
    for (const code of ['LOOKUP_NOT_POSSIBLE', 'LOOKUP_ERROR', 'LOOKUP_THRESHOLD_NO_ACCOUNT', 'LOOKUP_THRESHOLD_ERROR']) expect(carrierCodeText(code), code).toMatch(/hãng/);
    for (const other of ['NO_SERVICE', 'hãng nói chưa nhận được', 'constructor']) expect(carrierCodeText(other)).toBe(other);
  });
});
