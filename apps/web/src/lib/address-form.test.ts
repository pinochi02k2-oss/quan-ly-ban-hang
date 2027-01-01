import { describe, expect, it } from 'vitest';
import { emptyText, findPlaces, foundText, goesThere, NO_ADDRESS, typedOf, typedPlace, type TypedAddress } from './address-form';
import type { ShipTo } from './order-changes';

const HOME: ShipTo = { addressId: 'a', recipientName: 'Lan', phone: '0912345678', provinceCode: '01', districtCode: null, wardCode: '00004', line: '5 Hàng Bài' };
const PLACES = ['Thành phố Hà Nội', 'Thành phố Hồ Chí Minh', 'Thành phố Đà Nẵng', 'Tỉnh Đắk Lắk', 'Tỉnh Đồng Nai', 'Tỉnh Bình Dương'].map((fullName, n) => ({ code: String(n), fullName }));

describe('ORD-W1 an address as somebody types it', () => {
  it('says what is still missing, in the order of the form; blanks are nothing', () => {
    expect(emptyText(NO_ADDRESS)).toBe('Còn thiếu: người nhận · số điện thoại · tỉnh, thành phố · phường, xã · số nhà, tên đường.');
    expect(emptyText({ ...HOME, phone: '  ', wardCode: '' })).toBe('Còn thiếu: số điện thoại · phường, xã.');
    expect(emptyText(HOME)).toBeNull();
  });

  it('knows that an order goes there already, however the phone number is written', () => {
    const typed = (more: Partial<TypedAddress> = {}): TypedAddress => ({ ...typedOf(HOME), ...more });
    for (const phone of ['0912345678', '0912 345 678', '0912.345.678', '+84 912-345-678', '84912345678', '(+84)912345678']) expect(goesThere(HOME, typed({ phone })), phone).toBe(true);
    expect(goesThere(HOME, typed({ recipientName: ' Lan ', line: '5 Hàng Bài ' }))).toBe(true);
    const others: Partial<TypedAddress>[] = [{ phone: '0912345679' }, { phone: '84912345' }, { recipientName: 'lan' }, { provinceCode: '79' }, { wardCode: '00008' }, { line: '5 Hàng Bạc' }];
    for (const more of others) expect(goesThere(HOME, typed(more)), JSON.stringify(more)).toBe(false);
    expect(goesThere(null, typed())).toBe(false);
    expect(goesThere({ ...HOME, districtCode: '001' }, typed()), 'the form drops the old district, so it is another address').toBe(false);
  });

  it('sends the five fields of the form, whatever else the stored address has', () => {
    expect(typedOf({ ...HOME, id: 'x', version: 3 } as TypedAddress)).toEqual({ recipientName: 'Lan', phone: '0912345678', provinceCode: '01', wardCode: '00004', line: '5 Hàng Bài' });
  });

  it('finds a place without accents, by parts of its words in any order, or by first letters', () => {
    const found = (typed: string) => findPlaces(PLACES, typed).map((p) => p.fullName);
    expect(found('ha noi')).toEqual(['Thành phố Hà Nội']);
    expect(found('NỘI hà')).toEqual(['Thành phố Hà Nội']);
    expect(found('hcm')).toEqual(['Thành phố Hồ Chí Minh']);
    expect(found('tp.hcm'), 'a dot stands between two words').toEqual(['Thành phố Hồ Chí Minh']);
    expect(found('dak lak')).toEqual(['Tỉnh Đắk Lắk']);
    expect(found('đ')).toEqual(['Thành phố Đà Nẵng', 'Tỉnh Đắk Lắk', 'Tỉnh Đồng Nai', 'Tỉnh Bình Dương']);
    expect(found('Hà Nội'.normalize('NFD')), 'accents as marks of their own').toEqual(['Thành phố Hà Nội']);
    expect(found('  ')).toHaveLength(PLACES.length);
    expect(found('quận 1')).toEqual([]);
  });

  it('what is typed chooses the only place that is left, and takes back the one that was chosen as long as there are several or none', () => {
    const [hanoi, hcm] = PLACES;
    expect([typedPlace('noi', [hanoi!]), typedPlace('thanh', [hanoi!, hcm!]), typedPlace('xyz', [])]).toEqual(['0', '', '']);
    expect([typedPlace('', PLACES), typedPlace('  ', [hanoi!])], 'an empty box chooses nothing').toEqual([null, null]);
  });

  it('says what the box above the list has found', () => {
    expect([foundText('', PLACES, PLACES), foundText('noi', PLACES, [PLACES[0]!]), foundText('thanh', PLACES, PLACES)]).toEqual(['', 'Đã chọn Thành phố Hà Nội.', '6 nơi có chữ này: gõ thêm, hoặc chọn trong danh sách.']);
    expect(foundText('quan 1', PLACES, []), 'the names before July 2025 are not in the list').toContain('tên cũ');
    expect([foundText('', null, []), foundText('ba dinh', null, [])], 'the list is on its way').toEqual(['Đang tải danh sách…', 'Đang tải danh sách…']);
  });
});
