/** How people in a shop address a buyer. In front of a name it says nothing about the name. */
const TITLES = new Set(['anh', 'bà', 'ba', 'bác', 'bac', 'bạn', 'ban', 'chị', 'chi', 'chú', 'chu', 'cô', 'co', 'em', 'ông', 'ong']);

/**
 * What somebody typed to find a buyer: the words of a name, or undefined when it can only be a phone number. A title in front, also as one
 * letter ("chị Hoa", "c. Hoa"), is left out: few buyers have it in their name. So "Anh Thư" finds "Minh Thư" as well, but nobody is missed.
 */
export function nameWords(text: string): string[] | undefined {
  if (/^[\d\s.+()-]+$/.test(text)) return undefined;
  const words = text.normalize('NFC').split(/[\s.,]+/).filter((w) => w !== '');
  const [first, ...rest] = words;
  if (first === undefined) return [text.trim()];
  return rest.length > 0 && (first.length === 1 || TITLES.has(first.toLowerCase())) ? rest : words;
}
