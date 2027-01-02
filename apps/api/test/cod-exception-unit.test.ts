import { describe, expect, it } from 'vitest';
import { codExceptionDue, codProblem, type CodAmounts } from '../src/modules/shipping/domain/cod-exception';

const v = (live: string | null, sent: string, accepted: string | null): CodAmounts => ({ live, sent, accepted });

/** ONE-62 (ADR-016 OD-4; STEP_13F_PLAN §2.2 point 3): when the check opens an exception. No database. */
describe('ONE-62 when a COD at the carrier needs a person (pure rule)', () => {
  it.each([
    ['ROW', v('300', '300', null), false],
    ['ROW', v('200', '300', null), true],
    ['ROW', v('300', '300', '300'), false],
    ['ROW', v('300', '300', '250'), true],
    ['ROW', v('200', '300', '200'), true], // ONE-25: on a row both amounts count
    ['PARCEL', v('300', '300', '300'), false],
    ['PARCEL', v('200', '300', '300'), true],
    ['PARCEL', v('200', '300', '200'), false], // the carrier collects what the order says
    ['PARCEL', v('300', '300', '250'), true],
    ['PARCEL', v('200', '300', null), true],
    ['PARCEL', v('0', '300', '300'), true],
    ['ROW', v(null, '300', null), false], // nothing to compare with
    ['PARCEL', v(null, '300', '300'), false],
  ] as const)('%s %o is a problem: %s', (place, now, problem) => {
    expect(codProblem(place, now)).toBe(problem);
    expect(codExceptionDue(place, now, null)).toBe(problem); // nobody has closed one yet
  });

  it.each([
    ['the same values never', v('200', '300', '300'), v('200', '300', '300'), false],
    ['another live COD with a problem', v('100', '300', '300'), v('200', '300', '300'), true],
    ['F-1: back to what was sent, because the carrier may have been told the other amount', v('300', '300', '300'), v('200', '300', '300'), true],
    ['the carrier has accepted the old amount since', v('200', '300', '300'), v('200', '300', null), true],
    ['the carrier has accepted the live amount since', v('200', '300', '200'), v('200', '300', null), false],
    ['at the closing it could not be computed, now it is right', v('300', '300', '300'), v(null, '300', '300'), false],
    ['at the closing it could not be computed, now it is wrong', v('200', '300', '300'), v(null, '300', '300'), true],
    ['it cannot be computed now', v(null, '300', '300'), v('200', '300', '300'), false],
  ] as const)('after a closing: %s', (_what, now, closing, due) => {
    expect(codExceptionDue('PARCEL', now, closing)).toBe(due);
  });
});
