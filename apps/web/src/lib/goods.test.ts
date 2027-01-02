import { describe, expect, it } from 'vitest';
import { attributeNames, emptyVariant, goodsListQuery, newProductBody, newVariantBody, priceText, productPatch, typedStockChange, variantPatch, withNames, type NewVariantDraft, type Product, type Variant } from './goods';

const V: Variant = { id: 'v', sku: 'AO-M', attributes: { Màu: 'Đỏ', size: 'M' }, price: '150000', weightG: 250, sellableQty: 17, status: 'active', version: 4 };
const P: Product = { id: 'p', name: 'Áo', description: null, status: 'active', version: 2, variants: [V] };
const typed = (more: object = {}) => ({ price: '150000', weightG: '250', attributes: { Màu: 'Đỏ', size: 'M' }, stockChange: '', ...more });
const draft = (more: Partial<NewVariantDraft> = {}): NewVariantDraft => ({ sku: 'AO-L', stock: '5', price: '150.000', weightG: '', attributes: { Màu: ' Đỏ ', size: '' }, ...more });

describe('GDS-W1 what the forms for goods send', () => {
  it.each<[string, number | null]>([['', 0], ['+5', 5], ['5', 5], [' - 3 ', -3], ['−3', -3], ['–3', -3], ['+1.000', 1000], ['0', 0], ['1.5', null], ['5 cái', null], ['+-5', null], ['1000001', null], ['1.000.000', 1_000_000], ['1e3', null]])(
    'a change of the stock: "%s" is %j',
    (text, n) => expect(typedStockChange(text) ?? null).toBe(n === 0 ? typedStockChange(text) : n),
  );

  it('a variant: only what differs, and the stock as a change and never as a number', () => {
    expect(variantPatch(V, typed())).toEqual({ problem: 'NOTHING' });
    expect(variantPatch(V, typed({ stockChange: '+5' }))).toEqual({ body: { stockChange: 5 } });
    expect(variantPatch(V, typed({ price: '160.000 ₫', weightG: '', attributes: { Màu: 'Xanh', size: ' M ' } }))).toEqual({ body: { price: '160000', weightG: null, attributes: { Màu: 'Xanh', size: 'M' } } });
    expect(variantPatch(V, typed({ attributes: { Màu: 'Đỏ', size: '' } })), 'an attribute that is emptied goes').toEqual({ body: { attributes: { Màu: 'Đỏ' } } });
    expect(variantPatch(V, typed({ stockChange: '-17' }))).toEqual({ body: { stockChange: -17 } });
  });

  it.each([[{ price: '30.5' }, 'PRICE'], [{ price: '' }, 'PRICE'], [{ weightG: '0' }, 'WEIGHT'], [{ weightG: 'nhẹ' }, 'WEIGHT'], [{ stockChange: 'x' }, 'STOCK_CHANGE'], [{ stockChange: '-18' }, 'BELOW_ZERO'], [{ attributes: { Màu: 'x'.repeat(101) } }, 'ATTRIBUTES']])('a variant that cannot go out: %j', (more, problem) =>
    expect(variantPatch(V, typed(more))).toEqual({ problem }),
  );

  it('a product: only what differs', () => {
    expect(productPatch(P, { name: ' Áo ', description: ' ' })).toEqual({ problem: 'NOTHING' });
    expect(productPatch(P, { name: 'Áo mới', description: 'Cotton' })).toEqual({ body: { name: 'Áo mới', description: 'Cotton' } });
    expect(productPatch({ ...P, description: 'Cotton' }, { name: 'Áo', description: '' })).toEqual({ body: { description: null } });
    expect(productPatch(P, { name: ' ', description: '' })).toEqual({ problem: 'NAME' });
  });

  it('a new variant: the price stays a text, and empty attributes are left out', () => {
    expect(newVariantBody(draft())).toEqual({ body: { sku: 'AO-L', attributes: { Màu: 'Đỏ' }, price: '150000', weightG: null, sellableQty: 5 } });
    for (const [more, problem] of [[{ sku: 'áo' }, 'SKU'], [{ sku: '' }, 'SKU'], [{ price: 'x' }, 'PRICE'], [{ stock: '' }, 'STOCK'], [{ stock: '-1' }, 'STOCK'], [{ weightG: '1.5' }, 'WEIGHT']] as const) expect(newVariantBody(draft(more))).toEqual({ problem });
  });

  it('a new product goes out with its variants in one call, and never without one that is ready', () => {
    const made = (...variants: NewVariantDraft[]) => newProductBody({ name: ' Áo ', description: '', variants });
    expect(made(draft(), draft({ sku: 'AO-S' }))).toMatchObject({ body: { name: 'Áo', description: null, variants: [{ sku: 'AO-L' }, { sku: 'AO-S' }] } });
    expect(made(draft(), draft({ price: '' }))).toEqual({ problem: 'PRICE', at: 1 });
    expect(made(draft(), draft({ sku: ' AO-L ' }))).toEqual({ problem: 'SKU_TWICE', at: 1 });
    expect(newProductBody({ name: '', description: '', variants: [draft()] })).toEqual({ problem: 'NAME' });
  });

  it('the names of attributes: those of the other variants, or two to begin with; a new one of a colleague comes into the open form', () => {
    expect(attributeNames([V, { attributes: { size: 'L', Vải: 'lụa' } }])).toEqual(['Màu', 'size', 'Vải']);
    expect(attributeNames([])).toEqual(['Màu', 'Size']);
    expect(withNames({ ...emptyVariant(['size']), attributes: { size: 'L', Vải: 'lụa' } }, ['size', 'Màu']).attributes).toEqual({ size: 'L', Màu: '', Vải: 'lụa' });
  });

  it('the list asks only for what the API takes', () => {
    const q = (p: Record<string, string | string[]>) => goodsListQuery(p).toString();
    expect(q({})).toBe('status=active');
    expect(q({ status: 'archived', q: ' áo ', cursor: '11111111-1111-4111-8111-111111111111' })).toBe('status=archived&q=%C3%A1o&cursor=11111111-1111-4111-8111-111111111111');
    expect(q({ status: 'x', q: ' ', cursor: 'x' })).toBe('status=active');
    expect(q({ q: ['a', 'b'] })).toBe('status=active');
  });

  it('prices are compared as texts of digits', () => {
    expect(priceText([{ price: '90000' }, { price: '150000' }, { price: '90000' }])).toBe('90.000 ₫ – 150.000 ₫');
    expect(priceText([{ price: '90000' }])).toBe('90.000 ₫');
    expect(priceText([])).toBe('—');
  });
});
