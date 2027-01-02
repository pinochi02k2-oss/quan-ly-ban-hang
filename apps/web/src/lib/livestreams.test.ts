import { describe, expect, it } from 'vitest';
import { channelText, commentsBody, lineProblem, linesOfPaste, livestreamBody, madeBefore, MOST_LINES, NO_LINE, shownComment, typedCode, vnInstant, withPasted, type Livestream } from './livestreams';

describe('LIV-W1 what the forms of a livestream send', () => {
  it.each([['a12', 'A12'], [' B7 ', 'B7'], ['abc1234', 'ABC1234'], ['12', null], ['A', null], ['ABCD1', null], ['Á1', null], ['A-1', null]])('the code "%s" is %j', (text, code) => expect(typedCode(text)).toBe(code));

  it('a new livestream: title and channel; the time is the one in Vietnam', () => {
    expect(livestreamBody({ title: ' Live ', channelId: 'c', at: '2027-01-05T20:00' })).toEqual({ socialAccountId: 'c', title: 'Live', scheduledAt: '2027-01-05T20:00:00+07:00' });
    expect(livestreamBody({ title: 'Live', channelId: 'c', at: '' })).toMatchObject({ scheduledAt: null });
    for (const d of [{ title: ' ', channelId: 'c', at: '' }, { title: 'Live', channelId: '', at: '' }]) expect(livestreamBody(d)).toBeNull();
    expect(vnInstant('hôm nay')).toBeNull();
  });

  it('a livestream of an earlier press is known by its title, its channel and its time', () => {
    const since = Date.parse('2027-01-05T13:00:00Z');
    const live = (more: Partial<Livestream>): Livestream => ({ id: 'l', socialAccountId: 'c', title: 'Live', status: 'SCHEDULED', scheduledAt: null, startedAt: null, endedAt: null, createdAt: '2027-01-05T13:00:02Z', ...more });
    const d = { title: ' Live', channelId: 'c', at: '' };
    expect(madeBefore([live({ title: 'Live 2' }), live({ id: 'mine' })], d, since)?.id).toBe('mine');
    for (const other of [{ title: 'Live 2' }, { socialAccountId: 'd' }, { createdAt: '2027-01-04T13:00:00Z' }]) expect(madeBefore([live(other)], d, since)).toBeUndefined();
  });

  it('a simulated channel says so', () => {
    expect(channelText({ id: 'c', name: 'Trang A', platform: 'FACEBOOK_PAGE', isSimulated: true })).toBe('Trang A (Facebook, mô phỏng)');
    expect(channelText({ id: 'c', name: 'Bán tay', platform: 'MANUAL', isSimulated: false })).toBe('Bán tay (nhập tay)');
    expect(channelText(undefined)).toBe('Kênh đã ngừng dùng');
  });
});

describe('LIV-W2 comments that are typed in', () => {
  it('pasted text becomes lines in the same order; empty lines go, and a line without a name has to get one', () => {
    const { lines, rest } = linesOfPaste('Lan: chốt A12\r\n\n  \nMai：B7 size: M\nA12 đỏ\n: B7\nHoa:');
    expect(lines).toEqual([
      { name: 'Lan', text: 'chốt A12' },
      { name: 'Mai', text: 'B7 size: M' },
      { name: '', text: 'A12 đỏ' },
      { name: '', text: 'B7' },
      { name: 'Hoa', text: '' },
    ]);
    expect(rest).toBe('');
    expect(lines.map(lineProblem)).toEqual([null, null, 'NAME', 'NAME', 'TEXT']);
    expect(commentsBody(lines), 'nothing goes out as long as one is not ready').toBeNull();
  });

  it('a name with a colon is cut too early, which somebody sees and puts right before anything goes out', () => {
    const [line] = linesOfPaste('Shop: Lan: chốt A12').lines;
    expect(line).toEqual({ name: 'Shop', text: 'Lan: chốt A12' });
    expect(commentsBody([{ name: 'Shop: Lan', text: 'chốt A12' }])).toEqual({ comments: [{ authorName: 'Shop: Lan', text: 'chốt A12' }] });
  });

  it('more than one sending takes: the rest stays where it was pasted', () => {
    const pasted = Array.from({ length: MOST_LINES + 2 }, (_, i) => `Khách ${i}: A1`).join('\n');
    const { lines, rest } = linesOfPaste(pasted);
    expect(lines).toHaveLength(MOST_LINES);
    expect(rest).toBe(`Khách ${MOST_LINES}: A1\nKhách ${MOST_LINES + 1}: A1`);
    expect(linesOfPaste('Lan: A1\nMai: A1', 1)).toEqual({ lines: [{ name: 'Lan', text: 'A1' }], rest: 'Mai: A1' });
    expect(commentsBody([...lines, { name: 'x', text: 'y' }])).toBeNull();
  });

  it('what goes out are the lines that say something, in their order', () => {
    const typed = withPasted([NO_LINE, { name: 'Lan ', text: ' A1' }, NO_LINE], [{ name: 'Mai', text: 'B7' }]);
    expect(typed).toEqual([{ name: 'Lan ', text: ' A1' }, { name: 'Mai', text: 'B7' }]);
    expect(commentsBody([...typed, NO_LINE])).toEqual({ comments: [{ authorName: 'Lan', text: 'A1' }, { authorName: 'Mai', text: 'B7' }] });
    expect(commentsBody([NO_LINE])).toBeNull();
    expect([lineProblem({ name: 'x'.repeat(201), text: 'y' }), lineProblem({ name: 'x', text: 'y'.repeat(2001) })]).toEqual(['LONG_NAME', 'LONG_TEXT']);
  });
});

it('LIV-W3 of a comment only name, text, time and state are shown', () => {
  const c = { id: 'c', authorName: 'Lan', authorPlatformId: 'psid-1', rawText: 'A1', orderKey: 'T', parseStatus: 'ORDERED', parseResult: { x: 1 }, customerId: 'k' };
  expect(shownComment(c)).toEqual({ name: 'Lan', text: 'A1', at: 'T', state: 'ORDERED' });
});
