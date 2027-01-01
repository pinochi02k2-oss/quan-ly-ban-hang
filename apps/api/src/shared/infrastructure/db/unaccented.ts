/**
 * A text in small letters, without accents and in plain letters, for a search: "Lân", "LAN" and "𝑳𝒂𝒏" all read "lan". It does not depend on
 * the language that the database was made with. Both sides of a comparison have to go through it.
 */
export const unaccentedSql = (text: string) => `lower(translate(regexp_replace(normalize(${text}, NFKD), '[\\u0300-\\u036f]', '', 'g'), 'đĐ', 'dd'))`;

/** Each of these words (a text[] parameter) as a pattern that finds it anywhere, or, with `whole`, only between spaces. */
const patterns = (words: string, whole: boolean) => {
  const edge = whole ? '% ' : '%';
  return `ARRAY(SELECT '${edge}' || regexp_replace(${unaccentedSql('w')}, '([\\\\%_])', '\\\\\\1', 'g') || '${[...edge].reverse().join('')}' FROM unnest(${words}::text[]) w)`;
};

/** Whether every word stands somewhere in the text, in any order. The text is read once, however many words there are. */
export const hasWordsSql = (text: string, words: string) => `${unaccentedSql(text)} LIKE ALL (${patterns(words, false)})`;
/** The same for whole words: "m" is one in "Áo thun M", but not in "Áo mới". */
export const hasWholeWordsSql = (text: string, words: string) => `${unaccentedSql(`' ' || ${text} || ' '`)} LIKE ALL (${patterns(words, true)})`;
