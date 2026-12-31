import { describe, expect, it } from 'vitest';
import { readCarefully, soundsCancelled } from '../src/modules/live/domain/careful-reading';
import type { LineupEntry } from '../src/modules/live/domain/comment-parser';
import { suggest, type Proposal, type Suggestion } from '../src/modules/live/domain/review-suggestion';

const LINEUP: LineupEntry[] = [
  { liveCode: 'A1', productId: 'ao', variants: [{ variantId: 'ao', attributes: {} }] },
  { liveCode: 'B7', productId: 'quan', variants: ['M', 'L'].map((size) => ({ variantId: `quan-${size}`, attributes: { size } })) },
  { liveCode: 'A12', productId: 'vay', variants: [['Xanh', 'M'], ['Đỏ', 'M'], ['Đỏ', 'L'], ['Đỏ đô', 'L']].map(([color, size]) => ({ variantId: `vay-${color}-${size}`, attributes: { color: color!, size: size! } })) },
  { liveCode: 'C3', productId: 'be', variants: ['1', '2', '3'].map((size) => ({ variantId: `be-${size}`, attributes: { size } })) },
  { liveCode: 'D5', productId: 'giay', variants: ['38', '39'].map((size) => ({ variantId: `giay-${size}`, attributes: { size } })) },
  { liveCode: 'H2', productId: 'vo', variants: ['XL', '2XL'].map((size) => ({ variantId: `vo-${size}`, attributes: { size } })) },
  { liveCode: 'E9', productId: 'dam', variants: [['Cam', 'S'], ['Trắng', 'S'], ['Vàng', 'L'], ['Xanh lá', 'L'], ['Xanh', 'L']].map(([color, size]) => ({ variantId: `dam-${color}-${size}`, attributes: { color: color!, size: size! } })) },
  { liveCode: 'K4', productId: 'dai', variants: ['S (45kg)', 'L (50kg+)'].map((size) => ({ variantId: `dai-${size}`, attributes: { size } })) },
  { liveCode: 'M3', productId: 'bo', variants: ['Đũi', 'Lụa'].map((material) => ({ variantId: `bo-${material}`, attributes: { size: 'M', color: 'Đỏ', material } })) },
  { liveCode: 'N1', productId: 'non', variants: ['M', ''].map((size) => ({ variantId: `non-${size}`, attributes: { size } })) },
];
const anything = () => true;
const ai = (liveCode: string | null, quantity: number, variantHint: string | null = null): Proposal => ({ isOrder: true, liveCode, quantity, variantHint });
/** What a form is filled in with for this text, when a decision may take any of the goods. */
const filled = (text: string, proposal: Proposal | null = null, allowed: (variantId: string) => boolean = anything) => suggest(text, LINEUP, proposal, allowed);
const byRules = (variantId: string | null, quantity: number | null): Suggestion => ({ by: 'RULES', variantId, quantity });
const byAi = (variantId: string, quantity: number | null): Suggestion => ({ by: 'AI', variantId, quantity });

/** STEP_REVIEW_SCREEN_PLAN §4 point 5: an empty field makes a person read, a wrong one is accepted in a hurry. */
describe('RVW-13 what the form for a waiting comment is filled in with', () => {
  it.each<[text: string, goods: string, quantity: number]>([
    ['chốt A1', 'ao', 1],
    ['a1', 'ao', 1],
    ['A1 x2', 'ao', 2],
    ['chốt thêm A1', 'ao', 1],
    ['cho mình A1 sl 3 nha', 'ao', 3],
    ['cho em 2 cái A1 với ạ', 'ao', 2],
    ['cho em 2 cai A1 voi a', 'ao', 2],
    ['lấy một cái áo A1', 'ao', 1],
    ['cho em xin A1 luôn đi', 'ao', 1],
    ['chốt 1 A1', 'ao', 1],
    ['2 bộ A1 nhé', 'ao', 2],
    ['2 bo A1 nhe', 'ao', 2],
    ['2 đôi A1', 'ao', 2],
    ['2 doi A1', 'ao', 2],
    ['B7 L', 'quan-L', 1],
    ['B7 size m x4', 'quan-M', 4],
    ['m lấy B7 size L', 'quan-L', 1],
    ['A12 đỏ size L x2', 'vay-Đỏ-L', 2],
    ['A12 do size L x2', 'vay-Đỏ-L', 2],
    ['A12 màu đỏ đô', 'vay-Đỏ đô-L', 1],
    ['A12 xanh', 'vay-Xanh-M', 1],
    ['A12 XANH M', 'vay-Xanh-M', 1],
    ['A1 x2 sđt 0912345678', 'ao', 2],
    ['A1 0912 345 678', 'ao', 1],
    ['A1 +84 912.345.678 nha', 'ao', 1],
    ['A12, đỏ, L', 'vay-Đỏ-L', 1],
    ['A12-M-xanh', 'vay-Xanh-M', 1],
    ['A12 L do', 'vay-Đỏ-L', 1],
    ['A12 x2 do L', 'vay-Đỏ-L', 2],
    ['2 cái m A12 đỏ', 'vay-Đỏ-M', 2],
    ['đỏ m A12', 'vay-Đỏ-M', 1],
    ['A12 mau do size m', 'vay-Đỏ-M', 1],
    ['mẫu A12 loại M màu đỏ', 'vay-Đỏ-M', 1],
    ['A12 đỏ M cho em nha', 'vay-Đỏ-M', 1],
    ['C3 size 2', 'be-2', 1],
    ['C3 sz: 2 x3', 'be-2', 3],
    ['C3 số 2 3 cái', 'be-2', 3],
    ['lấy size 2 cái C3', 'be-2', 1],
    ['D5 39', 'giay-39', 1],
    ['D5-39', 'giay-39', 1],
    ['D5 39 x2', 'giay-39', 2],
    ['lấy 2 đôi D5 39', 'giay-39', 2],
    ['1 đôi D5 size 39', 'giay-39', 1],
    ['E9 xanh la', 'dam-Xanh lá-L', 1],
    ['E9 L xanh', 'dam-Xanh-L', 1],
    ['E9 vang nha', 'dam-Vàng-L', 1],
    ['E9 cam cảm ơn shop', 'dam-Cam-S', 1],
    ['s ơi E9 trắng nha', 'dam-Trắng-S', 1],
    ['E9 trắng s ơi, cam on nha', 'dam-Trắng-S', 1],
    ['A1 - 1 cái', 'ao', 1],
    ['A1 - x2 thanks shop', 'ao', 2],
    ['A12 đỏ M ship cod nha', 'vay-Đỏ-M', 1],
    ['H2 2xl', 'vo-2XL', 1],
    ['H2 xl x2', 'vo-XL', 2],
    ['lấy sz m B7', 'quan-M', 1],
    ['lấy cỡ m B7', 'quan-M', 1],
    ['lấy size: m B7', 'quan-M', 1],
    ['lấy màu do A12 L', 'vay-Đỏ-L', 1],
    ['lấy mẫu do A12 L', 'vay-Đỏ-L', 1],
    ['C3 cỡ 2', 'be-2', 1],
    ['C3 so 2', 'be-2', 1],
    ['K4 l (50kg+)', 'dai-L (50kg+)', 1],
    ['M3 m do dui', 'bo-Đũi', 1],
    ['N1 M', 'non-M', 1],
  ])('a clear text: "%s"', (text, goods, quantity) => {
    expect(filled(text)).toEqual(byRules(goods, quantity));
  });

  it.each([
    ...['huỷ A1', 'hủy A1', 'huy A1', 'xoá đơn A1 giúp em', 'bỏ A1 giúp mình', 'A1 bo', 'cancel A1', 'thôi không lấy A1 nữa', 'A1 thoi nha', 'A1 bớt 1 cái', 'A1 đổi ý rồi', 'chốt nhầm A1', 'khoan A1 đã', 'khỏi A1 nha', 'em bùng A1 nhé', 'đừng A1 nha'],
    ...['thôi em không mua A1 nữa', 'A1 ko mua nữa', 'A1 k lấy', 'hong lấy A1', 'A1 không còn muốn lấy', 'em không thích A1', 'A1 đừng gửi', 'A1 dung gui', 'A1 ko can nua', 'cho em đổi A1 sang B7'],
    ...['hông mua A1', 'hổng mua A1', 'kg mua A1', 'khg mua A1', 'hok mua A1', 'hem mua A1', 'không đặt A1', 'không chốt A1', 'không nhận A1', 'không giao A1', 'không ship A1', 'đừng tính A1', 'trả lại A1', 'trả hàng A1', 'hoàn tiền A1'],
    ...['A1 kh lấy nữa', 'A1 kô lấy', 'A1 k0 lấy', 'A1 hk lấy', 'A1 khum lấy', 'A1 chưa lấy nha', 'A1 chua chot', 'A1 ko order nữa', 'A1 ko giữ nữa', 'A1 không tính nha', 'A1 không lên đơn', 'A1 không có nhu cầu', 'A1 ko con nhu cau'],
    ...['A1 ❌', '❌A1', 'A1 ✖️', 'A1 ❎', 'A1 🚫', '⛔ A1', 'thay A1 bằng B7', 'ghi sai A1 rồi', 'A1 lộn rồi', 'sửa A1 giúp em', 'A1 để lần sau', 'chuyển sang A1', 'A1 chuyen qua size L', 'rút đơn A1'],
  ])('nothing at all, whatever the AI proposes: "%s" sounds like a cancellation or a change', (text) => {
    expect(readCarefully(text, LINEUP).cancels).toBe(true);
    expect(soundsCancelled(text)).toBe(true);
    expect([filled(text), filled(text, ai('A1', 1))]).toEqual([null, null]);
  });

  it.each(['A1 còn không shop?', 'A1 còn không ạ', 'A1 bao nhiêu vậy', 'A1 giá nhiêu', 'A1 bn', 'A1 hết chưa', 'A1 được không shop', 'B7 có size L ko', 'A1 k', 'A1?', 'cho em xem A1', 'A1 màu gì', 'A1 con khong', 'A1 đẹp hk', 'A1 co san kh', 'A1 đẹp khum', 'A1 có kô', 'A1 co k0', 'A1 đẹp kg', 'A1 đẹp khg', 'A1 đẹp hok', 'A1 đẹp hem', 'A1 đẹp hông', 'A1 mấy tiền', 'A1 sao shop', 'A1 màu nào', 'A1 đâu shop', 'cho hỏi A1', 'tư vấn A1', 'cho em coi A1', 'A1 còn', 'A1 giá', 'A1 hả'])(
    'nothing at all, whatever the AI proposes: "%s" is a question',
    (text) => {
      expect(readCarefully(text, LINEUP)).toMatchObject({ asks: true, cancels: false });
      expect([filled(text), filled(text, ai('A1', 1))]).toEqual([null, null]);
    },
  );

  it('nothing at all for a text with two live codes, whatever the AI proposes', () => {
    for (const text of ['A1 và B7 L', 'A1 x2, B7 L x1', 'chốt A1 B7']) {
      expect(readCarefully(text, LINEUP).liveCodes, text).toHaveLength(2);
      expect([filled(text), filled(text, ai('A1', 1))], text).toEqual([null, null]);
    }
  });

  it.each(['chốt A1', 'A12 đỏ đô size L', '2 bộ A1', '2 bo A1', '2 đôi A1', '2 doi A1', 'cảm ơn shop nhiều', 'bộ A1 đẹp quá', 'bơ A1', 'A1 giao nhanh nha', 'A1 địa chỉ 12 Lê Lợi', 'em chuyển khoản rồi A1', 'A1 -1', ''])('"%s" does not sound like a cancellation', (text) => {
    expect(soundsCancelled(text)).toBe(false);
  });

  it.each<[text: string, goods: string | null, why: string]>([
    ['chốt 2 A1', 'ao', 'the number is not where LSC reads it'],
    ['A1 2', 'ao', 'a number without a word'],
    ['A1 hai cái', 'ao', 'a number in words'],
    ['lấy hai A1', 'ao', 'a number in words'],
    ['A1 hai áo', 'ao', 'a number in words'],
    ...['ba', 'bốn', 'năm', 'sáu', 'bảy', 'bẩy', 'tám', 'chín', 'mười', 'chục', 'tá', 'vài', 'đôi', 'cặp'].map((n) => [`A1 ${n} cái`, 'ao', 'a number in words'] as [string, string, string]),
    ['A1 x20', 'ao', 'unusually many'],
    ['A1 x0', 'ao', 'none'],
    ['A1 x2 3', 'ao', 'two numbers'],
    ['A12 đỏ L 2 cái, xanh 1 cái', null, 'two numbers'],
    ['B7 L 3', 'quan-L', 'a number without a word, after the size'],
    ['D5 39 2', 'giay-39', 'a number without a word, after the size'],
    ['C3 2', null, 'the size or the pieces'],
    ['D5 45', null, 'a size that nobody has, or many pieces'],
    ['A1 -1', null, 'one less, or a hyphen'],
    ['A1 -2 cái', null, 'two less, or a hyphen'],
    ['A1-1', null, 'a hyphen, or another code'],
  ])('no quantity: "%s", %3$s', (text, goods) => {
    expect(filled(text)).toEqual(goods ? byRules(goods, null) : null);
  });

  it.each<[text: string, quantity: number | null, why: string]>([
    ['chốt B7', 1, 'the size is missing'],
    ['m lấy B7', 1, '"m" is the buyer'],
    ['A12 đỏ x3', 3, 'the size is missing'],
    ['A12 đỏ xanh', 1, 'no such goods'],
    ['A12 xanh L', 1, 'no such goods'],
    ['A12 xanh XL', null, 'no such size'],
    ['A12 xanh size 40', null, 'no such size'],
    ['A12 xanh số 40', null, 'no such size'],
    ['A12 xanh 2XL', null, 'no such size'],
    ['A12 tím M', null, 'no such colour'],
    ['A1 L', null, 'no such size'],
    ['A1 đen', null, 'no such colour'],
    ['A12 cái đó size M', null, 'a word that LSC does not know, although it looks like "đỏ"'],
    ['A1 như hôm qua', null, 'words that LSC does not know'],
    ['A1 x2 cho chị Lan', null, 'words that LSC does not know'],
    ['A1 x2 giao về 12 Lê Lợi', null, 'words that LSC does not know'],
    ['A1 1m6 mặc vừa', null, 'words that LSC does not know'],
    ['chốt 2 cái C3', 2, 'the number is that of the pieces, and the size is missing'],
    ['C3 1 cái', 1, 'the number is that of the pieces, and the size is missing'],
    ['C3 sl 2', 2, 'the number is that of the pieces, and the size is missing'],
    ['D5 38 39', 1, 'two sizes'],
    ['D5 38-39', 1, 'two sizes'],
    ['D5 39 cái', null, 'unusually many, and no size'],
    ['B7 sđt 0912345678 m', null, '"m" is the buyer'],
    ['E9 cảm ơn s', null, '"s" is the shop'],
    ['B7 cho m nha', null, '"m" is the buyer'],
    ['chốt đỏ A12 cho m nha', null, '"m" is the buyer'],
    ['A12 đỏ cho m 1 cái', null, '"m" is the buyer'],
    ['A12 đỏ m xin 1 cái', null, '"m" is the size or the buyer'],
    ['A12 đỏ m lấy 1 cái', null, '"m" is the size or the buyer'],
    ['E9 nha s', null, '"s" is the shop'],
    ['E9 s cho em 1 cái', null, '"s" is the size or the shop'],
    ['E9 S cam on shop', 1, 'thanks, and no colour'],
    ['vang E9 L', null, '"vang" is "vâng" as well'],
    ['H2 2 xl', null, 'one 2XL, or two XL'],
    ['lấy 2 XL H2', null, 'one 2XL, or two XL'],
    ['cho em do A12 L', null, '"do" without its accents, and not after the goods'],
  ])('no goods: "%s", %3$s', (text, quantity) => {
    expect(filled(text)).toEqual(quantity === null ? null : byRules(null, quantity));
  });

  it('what the AI knows is a guess, and marked as one', () => {
    for (const text of ['cho mình cái quần như hôm qua', 'B7 như hôm qua', '']) {
      expect(filled(text), text).toBeNull();
      expect(filled(text, ai('B7', 1, 'L')), text).toEqual(byAi('quan-L', 1));
      for (const nothing of [ai('B7', 1), ai('Z9', 1, 'L'), ai(null, 1, 'L'), { ...ai('B7', 1, 'L'), isOrder: false }]) expect(filled(text, nothing), text).toBeNull();
    }
    expect(filled('chốt Z9', ai('B7', 1, 'L')), 'whatever "Z9" is, it has a number').toEqual(byAi('quan-L', null));
    expect(filled('한 x2 A1', ai('A1', 2)), 'letters that LSC cannot take apart').toEqual(byAi('ao', null));
  });

  it('the AI adds something to the words of the buyer, but does not contradict them', () => {
    expect(filled('B7 M x2', ai('B7', 5, 'L')), 'a clear text').toEqual(byRules('quan-M', 2));
    expect(filled('B7 x2', ai('B7', 2, 'L')), 'the size').toEqual(byAi('quan-L', 2));
    expect(filled('B7 x2', ai('b7', 2, 'size l'))).toEqual(byAi('quan-L', 2));
    for (const quantity of [1, 5]) expect(filled('B7 x2', ai('B7', quantity, 'L')), 'another quantity').toEqual(byAi('quan-L', null));
    for (const text of ['2 B7', 'B7 x20', 'B7 hai cái']) expect(filled(text, ai('B7', 2, 'L')), text).toEqual(byAi('quan-L', null));
    expect(filled('B7 M như hôm qua', ai('B7', 1, 'L')), 'another size').toBeNull();
    for (const text of ['A12 xanh XL', 'A12 xanh 2XL', 'A12 size 40', 'A12 số 40', 'A12 tím M', 'A12 xanh L']) expect(filled(text, ai('A12', 1, 'xanh M')), text).toEqual(text === 'A12 xanh L' ? byRules(null, 1) : null);
    expect(filled('B7 x2', ai('A1', 2)), 'other goods').toEqual(byRules(null, 2));
    expect(filled('A1 như hôm qua', ai('Z9', 1)), 'goods that nobody sells').toBeNull();
    expect(filled('B7 x2', ai('B7', 2, null)), 'nothing new').toEqual(byRules(null, 2));
    expect(filled('B7 x2', ai('B7', 2, 'size 40')), 'a size that the goods do not have').toEqual(byRules(null, 2));
    expect(filled('A12 đỏ M giao về 12 Lê Lợi', ai('A12', 1, 'đỏ M'))).toEqual(byAi('vay-Đỏ-M', null));
    expect(filled('A12 đỏ như hôm qua', ai('A12', 1, 'L')), 'the goods that it names by itself are not clear').toBeNull();
    expect(filled('B7 cho m nha', ai('B7', 1, 'M')), 'it took the buyer for the size').toBeNull();
    expect(filled('cho em do A12 như hôm qua', ai('A12', 1, 'xanh M')), 'perhaps another colour').toBeNull();
    expect(filled('E9 S cam on shop nhiều', ai('E9', 1, 'trắng S'))).toEqual(byAi('dam-Trắng-S', 1));
    expect(filled('H2 2 xl như hôm qua', ai('H2', 2, 'XL')), 'one 2XL, or two XL').toBeNull();
    expect(filled('G8 45 đẹp quá', ai('G8', 1, 'size 39')), 'goods that nobody sells').toBeNull();
    expect(filled('D5 45 đẹp quá', ai('D5', 1, 'size 39')), 'another size').toBeNull();
  });

  it('no guess of the AI while a size or a colour stands there that the goods do not have', () => {
    for (const word of ['xs', 's', 'm', 'l', 'xl', '2xl', 'xxl', 'đen', 'trắng', 'đỏ', 'xanh', 'vàng', 'hồng', 'tím', 'cam', 'nâu', 'xám', 'kem', 'size nhỏ']) expect(filled(`A1 ${word} như hôm qua`, ai('A1', 1)), word).toBeNull();
    expect(filled('A1 như hôm qua', ai('A1', 1))).toEqual(byAi('ao', 1));
  });

  it('"m" is the buyer when it does something, but the size right after the goods', () => {
    for (const does of ['chốt', 'lấy', 'mua', 'đặt', 'muốn', 'cần', 'chot', 'lay', 'dat', 'muon', 'can', 'order', 'xin']) expect(filled(`m ${does} B7 như hôm qua`, ai('B7', 1, 'L')), does).toEqual(byAi('quan-L', 1));
    expect(filled('B7 m lấy như hôm qua', ai('B7', 1, 'L')), 'the size, or the buyer').toBeNull();
  });

  it('reads accents that are signs of their own, as some telephones send them', () => {
    expect(filled('chốt A12 đỏ size L x2'.normalize('NFD'))).toEqual(byRules('vay-Đỏ-L', 2));
    expect(soundsCancelled('huỷ A1'.normalize('NFD'))).toBe(true);
  });

  it('a long row of anything takes no time', () => {
    const at = performance.now();
    for (const piece of ['.', ' ', 'm ', 'm. ', '39 ', '0', '0 ', 'do ', 'size ', 'không ', 'A12 ']) for (const text of [`A12 ${piece.repeat(1000)} m`, `${piece.repeat(1000)} A12 m`]) filled(text, ai('A12', 1, 'đỏ M'));
    expect(performance.now() - at).toBeLessThan(2000);
  });

  it('never goods that a decision may not take', () => {
    const only = (...ids: string[]) => (variantId: string) => ids.includes(variantId);
    expect(filled('A1 x2', null, only('quan-L'))).toEqual(byRules(null, 2));
    expect(filled('B7', ai('B7', 1, 'L'), only('quan-L'))).toEqual(byAi('quan-L', 1));
    expect(filled('B7', ai('B7', 1, 'L'), only('quan-M'))).toEqual(byRules(null, 1));
    expect(filled('như hôm qua', ai('A1', 1), only())).toBeNull();
  });
});
