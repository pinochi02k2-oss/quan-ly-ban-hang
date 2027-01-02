import { isIPv4, isIPv6 } from 'node:net';

/**
 * What counts as one visitor: an IPv4 address as it is, also when it is written as IPv6 (`::ffff:…`), and of an IPv6 address its first 64
 * bits, because one household has all of them. Null when the text is no plain address: no port, brackets, zone or spaces.
 */
export function networkOf(address: string): string | null {
  if (isIPv4(address)) return address;
  if (!isIPv6(address) || address.includes('%')) return null;
  const words = wordsOf(address);
  if (words.slice(0, 5).every((w) => w === 0) && words[5] === 0xffff) return words.slice(6).flatMap((w) => [w >> 8, w & 0xff]).join('.');
  return `${words.slice(0, 4).map((w) => w.toString(16)).join(':')}::/64`;
}

/** The eight words of a valid IPv6 address. */
function wordsOf(address: string): number[] {
  const [head = '', tail] = address.split('::') as [string, string?];
  const before = parse(head);
  const after = parse(tail ?? '');
  return [...before, ...Array<number>(8 - before.length - after.length).fill(0), ...after];
}

/** The last part may be an IPv4 address, which is two words. */
const parse = (part: string): number[] =>
  part === '' ? [] : part.split(':').flatMap((w) => {
    if (!w.includes('.')) return [parseInt(w, 16)];
    const [a = 0, b = 0, c = 0, d = 0] = w.split('.').map(Number);
    return [(a << 8) | b, (c << 8) | d];
  });
