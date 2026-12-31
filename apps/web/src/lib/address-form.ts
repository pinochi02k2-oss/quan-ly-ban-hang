import type { ShipTo } from './order-changes';
import type { Place } from './places';

/** The fields of an address as somebody types them, of the administrative model of 2025 (no district). Pure; the API decides what is valid. */
export type TypedAddress = Pick<ShipTo, 'recipientName' | 'phone' | 'provinceCode' | 'wardCode' | 'line'>;
export const NO_ADDRESS: TypedAddress = { recipientName: '', phone: '', provinceCode: '', wardCode: '', line: '' };
/** In the order of the form. */
export const ADDRESS_LABEL = { recipientName: 'Người nhận', phone: 'Số điện thoại', provinceCode: 'Tỉnh, thành phố', wardCode: 'Phường, xã', line: 'Số nhà, tên đường' } as const satisfies Record<keyof TypedAddress, string>;
const FIELDS = Object.keys(ADDRESS_LABEL) as (keyof TypedAddress)[];

export const typedOf = (a: TypedAddress): TypedAddress => ({ recipientName: a.recipientName, phone: a.phone, provinceCode: a.provinceCode, wardCode: a.wardCode, line: a.line });

/** Why the address cannot be sent yet, or null. */
export function emptyText(a: TypedAddress): string | null {
  const empty = FIELDS.filter((f) => !a[f].trim()).map((f) => ADDRESS_LABEL[f].toLowerCase());
  return empty.length > 0 ? `Còn thiếu: ${empty.join(' · ')}.` : null;
}

/** "+84 912.345.678" is 0912345678, as the API stores it. */
const national = (phone: string) => phone.replace(/[\s.\-()]/g, '').replace(/^\+?84/, '0');
/** Whether an order goes to exactly the address that is typed. */
export const goesThere = (to: ShipTo | null, a: TypedAddress): boolean =>
  to !== null && to.districtCode === null && national(a.phone) === to.phone && (['recipientName', 'provinceCode', 'wardCode', 'line'] as const).every((f) => a[f].trim() === to[f]);

const plain = (text: string) => text.normalize('NFD').replace(/\p{M}/gu, '').replace(/đ/gi, 'd').toLowerCase();

/** The places with every typed word in their name, or in its first letters ("hcm"). Accents do not count. */
export function findPlaces(places: readonly Place[], typed: string): Place[] {
  const words = plain(typed).split(/[\s.,]+/).filter(Boolean);
  return places.filter(({ fullName }) => {
    const name = plain(fullName);
    const initials = name.split(/\s+/).map((word) => word[0]).join('');
    return words.every((word) => name.includes(word) || initials.includes(word));
  });
}

/** What the box above the list chooses while something stands in it: the only place that is left, or none. Null when it is empty. */
export const typedPlace = (typed: string, found: readonly Place[]): string | null => (typed.trim() ? (found.length === 1 ? found[0]!.code : '') : null);

/** What that box says while somebody types. `places` is null as long as the list is on its way. */
export function foundText(typed: string, places: readonly Place[] | null, found: readonly Place[]): string {
  if (places === null) return 'Đang tải danh sách…';
  if (!typed.trim()) return '';
  if (found.length === 0) return 'Không thấy. Có thể là tên cũ, trước tháng 7/2025: hỏi lại khách hoặc tra tên mới.';
  return found.length === 1 ? `Đã chọn ${found[0]!.fullName}.` : `${found.length} nơi có chữ này: gõ thêm, hoặc chọn trong danh sách.`;
}
