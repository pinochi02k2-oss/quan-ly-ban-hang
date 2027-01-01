import { fold, MAX_AUTO_QUANTITY, QTY_PATTERNS, type LineupEntry } from './comment-parser';

/** How a comment reads to somebody who fills in a form with it. */
export interface CarefulReading {
  /** The live codes of the lineup that it names. */
  liveCodes: string[];
  /** The buyer seems to want fewer goods, others or none. */
  cancels: boolean;
  asks: boolean;
  /** LSC knows every word of it. */
  clear: boolean;
  /** The only goods that have everything that the text names, or null. */
  variantId: string | null;
  /** Null when it is unusual, or when there is a number that LSC does not understand. */
  quantity: number | null;
}

/** Each word as it is written, and without its accents as many people type it: "bỏ" is also "bo", but never "bộ". */
const typed = (...words: string[]): string[] => words.flatMap((w) => [w, fold(w)]);
const anyOf = (words: readonly string[]): string => `(?:${words.join('|')})`;
const whole = (source: string, flags = ''): RegExp => new RegExp(`(?<![\\p{L}\\p{N}])(?:${source})(?![\\p{L}\\p{N}])`, `u${flags}`);
const small = (text: string): string => text.normalize('NFC').toLowerCase();
const escaped = (text: string): string => text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

const NO = ['ko', 'kô', 'k0', 'k', 'kh', 'kg', 'khg', 'hk', 'hok', 'hem', 'khum'];
const NOT = anyOf([...typed('không', 'hông', 'hổng', 'đừng', 'chưa'), ...NO]);
const WANT = anyOf([...typed('mua', 'lấy', 'đặt', 'chốt', 'nhận', 'cần', 'muốn', 'thích', 'gửi', 'giao', 'giữ', 'tính', 'lên đơn', 'nhu cầu'), 'ship', 'order']);
const CANCELS = new RegExp(
  `[❌✖❎🚫⛔]|${
    whole(
      [
        ...typed('huỷ', 'hủy', 'xoá', 'xóa', 'thôi', 'bớt', 'nhầm', 'khỏi', 'thay', 'sai', 'trả lại', 'trả hàng', 'hoàn tiền', 'rút đơn', 'lần sau', 'chuyển sang', 'chuyển qua'),
        ...['cancel', 'khoan', 'đừng', 'bùng', 'bỏ', 'đổi', 'lộn', 'sửa'],
        '(?:bo|doi)(?<!(?<![\\p{L}\\p{N}])\\d+\\s*(?:bo|doi))', // but "2 bo" and "2 doi" are "2 bộ" and "2 đôi"
        `${NOT}\\s+(?:${anyOf(typed('có', 'còn'))}\\s+)?${WANT}`,
      ].join('|'),
    ).source
  }`,
  'u',
);
const ASKS = whole([...typed('không', 'chưa', 'nhiêu', 'mấy', 'sao', 'nào', 'gì', 'đâu', 'hỏi', 'xem', 'tư vấn'), ...NO, 'hông', 'bn', 'coi', 'còn', 'giá', 'hả'].join('|'));

const PHONE = /(?:\+?84|0)[\s.\-()]*[35789](?:[\s.\-()]*\d){8}(?!\d)/g;
/** "cam on" is no orange. */
const THANKS = whole('c[aảá]m\\s*[oơ]n|thanks?|thank you|tks', 'g');
/** "s ơi": here "s" is the shop, and no size. */
const SHOP = whole('s(?=\\s+(?:ơi|oi))', 'g');

/** Two signs that nobody types: here stood the live code, a size, a colour or a quantity; here stood something that says nothing about the goods. */
const TAKEN = ' \uE000 ';
const GAP = ' \uE001 ';
const AFTER_TAKEN = '\\uE000[\\s\\p{P}]*';
const AFTER_KIND = `${whole('size|sz|cỡ|màu|mau|loại|mẫu').source}[\\s\\p{P}]*`;
const AFTER_SIZE = `${whole('size|sz|cỡ|số|so').source}[\\s\\p{P}]*`;
/** The word comes first in the pattern, so that a long row of dots before it costs nothing. */
const wordAfter = (word: string, where: string, then = ''): RegExp => new RegExp(`${whole(word).source}(?<=${where}${word})${then}`, 'gu');
/** "m lấy B7": somebody who does this is no size. */
const DOES = anyOf([...typed('chốt', 'lấy', 'mua', 'đặt', 'muốn', 'cần'), 'order', 'xin']);
const ME = new RegExp(`${whole('m').source}(?<!${AFTER_TAKEN}m)(?=\\s+${DOES})`, 'gu');
/** A size or a colour that is still there when those of the goods are taken out. */
const OTHER_GOODS = new RegExp(
  [
    `${AFTER_SIZE}\\d`,
    `${whole('size|sz').source}[\\s\\p{P}]*\\p{L}`,
    `\\d{2}(?<=${AFTER_TAKEN}\\d{2})`,
    whole('xs|s|m|l|\\d?x{1,4}l|đen|trắng|đỏ|xanh|vàng|hồng|tím|cam|nâu|xám|kem').source,
  ].join('|'),
  'u',
);
/** One 2XL, or two XL. */
const TWO_XL = whole('\\d\\s+x{1,4}l');
const NUMBERS = new Set(['hai', 'ba', 'bốn', 'năm', 'sáu', 'bảy', 'bẩy', 'tám', 'chín', 'mười', 'chục', 'tá', 'vài', 'đôi', 'cặp']);
/** Words of an order that change nothing about its goods. Some count with their accents only: "cam" is a colour, "dam" is "đậm" as well. */
const HARMLESS = new Set([
  ...typed('chốt', 'lấy', 'mua', 'đặt', 'đơn', 'thêm', 'nữa', 'mình', 'tôi', 'chị', 'cô', 'bạn', 'nhé', 'ạ', 'ơi', 'với', 'giúp', 'giùm', 'đi', 'luôn', 'liền', 'màu', 'mã', 'mẫu', 'loại', 'cỡ', 'số', 'cái', 'chiếc', 'một', 'sđt', 'đt'),
  ...['order', 'ship', 'cod', 'ck', 'cho', 'xin', 'em', 'e', 'mk', 'tui', 'c', 'anh', 'shop', 'nha', 'nhen', 'nghen', 'ngay', 'dùm', 'dạ', 'ok', 'size', 'sz', 'sp', 'x', 'bộ', 'áo', 'quần', 'váy', 'đầm'],
]);

/** Nobody names more sizes and colours in a row. */
const MOST_TURNS = 8;

/** One way to write a size, a colour or the like. */
interface Form {
  value: string;
  text: string;
  /** Where it counts. */
  at: RegExp;
  /** It may be the number of pieces as well, so that is read first. */
  late?: boolean;
}
/**
 * As it is written it counts anywhere. What can also mean something else counts only right after the live code, other goods, the quantity or
 * a word like "size": a single letter ("m" is "mình" as well), a number (also of pieces), and a word without its accents ("vang" is "vâng" as well).
 */
function formsOf(value: string): Form[] {
  const text = small(value).trim();
  const plain = fold(text);
  if (text === '') return [];
  if (/^\d+$/.test(text)) {
    const after = (where: string) => ({ value, text, at: wordAfter(text, where) });
    return [after(AFTER_SIZE), ...(Number(text) > MAX_AUTO_QUANTITY ? [{ ...after(AFTER_TAKEN), late: true }] : [])];
  }
  const near = (form: string, then?: string) => ({ value, text: form, at: wordAfter(escaped(form), `(?:${AFTER_TAKEN}|${AFTER_KIND})`, then) });
  if (text.length === 1) return [near(text, `(?!\\s+(?:${DOES}${text === 's' ? '|cho' : ''}))`)];
  return [{ value, text, at: whole(escaped(text), 'g') }, ...(plain === text ? [] : [near(plain)])];
}

/** Whether the buyer seems to want fewer goods, others or none. */
export const soundsCancelled = (text: string): boolean => CANCELS.test(small(text));

/**
 * Stricter than `parseComment`, which has to decide by itself and passes over what it does not know. Here a person looks at the comment, so
 * what is doubtful stays open. It takes out of the text what it understands: a phone number, the live code, the words for the goods, the
 * quantity. What is left has to be harmless.
 */
export function readCarefully(text: string, lineup: readonly LineupEntry[]): CarefulReading {
  const all = small(text);
  const named = lineup.filter((e) => whole(small(e.liveCode)).test(all));
  const variants = named.length === 1 ? named[0]!.variants : [];
  // The longest first: "xanh lá" before "xanh".
  const forms = [...new Set(variants.flatMap((v) => Object.values(v.attributes)))].flatMap(formsOf).sort((a, b) => b.text.length - a.text.length);
  const wanted = new Set<string>();

  let left = all.replace(PHONE, GAP).replace(THANKS, GAP).replace(SHOP, GAP);
  for (const e of named) left = left.replace(whole(small(e.liveCode), 'g'), TAKEN);
  /** More than once, because one can make room for the next: in "A12 M do" only "M" stands right after the code. */
  const take = (those: readonly Form[]) => {
    for (let n = 0, before = ''; n < MOST_TURNS && before !== left; n++) {
      before = left;
      for (const { value, at } of those) {
        left = left.replace(at, () => {
          wanted.add(value);
          return TAKEN;
        });
      }
    }
  };
  take(forms.filter((f) => !f.late));
  const folded = fold(left);
  const quantity = QTY_PATTERNS.map((p) => p.exec(folded)).find((m) => m !== null && !/^[-–−]\d/.test(folded.slice(m.index - 1)));
  // Without its accents a text is as long as before, but for scripts that nobody orders in.
  if (quantity && folded.length === left.length) left = left.slice(0, quantity.index) + TAKEN + left.slice(quantity.index + quantity[0].length);
  take(forms);
  left = left.replace(ME, GAP);

  // "-1" is one less, or a hyphen: nobody knows.
  const rest = left.match(/[-–−]\d+|[\p{L}\p{N}]+/gu) ?? [];
  const numbers = rest.filter((w) => /\d/.test(w) || NUMBERS.has(w));
  const pieces = quantity ? (numbers.length === 0 ? Number(quantity[1]) : 0) : numbers.every((n) => n === '1') ? 1 : 0;
  const fitting = variants.filter((v) => [...wanted].every((value) => Object.values(v.attributes).includes(value)));
  const twoXl = TWO_XL.test(all);
  const doubtful = twoXl || OTHER_GOODS.test(left) || forms.some((f) => whole(escaped(f.text)).test(left));
  return {
    liveCodes: named.map((e) => e.liveCode),
    cancels: CANCELS.test(all),
    asks: all.includes('?') || ASKS.test(all),
    clear: !twoXl && rest.every((w) => HARMLESS.has(w) || NUMBERS.has(w) || /^\d+$/.test(w)),
    variantId: fitting.length === 1 && !doubtful ? fitting[0]!.variantId : null,
    quantity: pieces >= 1 && pieces <= MAX_AUTO_QUANTITY ? pieces : null,
  };
}
