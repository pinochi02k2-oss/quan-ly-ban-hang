import { createElement, type ReactNode } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import type { Product, Variant } from '../../../lib/goods';
import { formOf, ids, onStage } from '../../../testing/markup';
import { KeepsTyped } from '../change-requests/use-write';
import { NewProductForm } from './new-product-form';
import { NewVariantForm } from './new-variant-form';
import NewProductPage from './new/page';
import GoodsPage from './page';
import { ProductForm } from './product-form';
import ProductPage from './product/page';
import type { Field } from './variant-fields';
import { VariantForm } from './variant-form';

const { answers, asked, push } = vi.hoisted(() => ({ answers: new Map<string, { status: number; body: unknown }>(), asked: [] as string[], push: vi.fn() }));
vi.mock('server-only', () => ({}));
vi.mock('next/navigation', () => ({ useRouter: () => ({ refresh: () => undefined, push }) }));
vi.mock('react', async (original) => ({ ...(await import('../../../testing/stage')).withStage(await original()), useTransition: () => [false, (does: () => void) => does()] }));
vi.mock('../../../lib/session', () => ({ api: (path: string) => (asked.push(path), Promise.resolve(answers.get(path.split('?')[0]!) ?? { status: 404, body: {} })) }));

const ID = '11111111-1111-4111-8111-111111111111';
const V: Variant = { id: 'v1', sku: 'AO-M', attributes: { Màu: 'Đỏ', Size: 'M' }, price: '150000', weightG: null, sellableQty: 17, status: 'active', version: 4 };
const P: Product = { id: ID, name: 'Áo <b>thun</b>', description: 'Cotton', status: 'active', version: 2, variants: [V, { ...V, id: 'v2', sku: 'AO-L', sellableQty: 0, status: 'archived' }] };
const me = (...permissions: string[]) => answers.set('/api/v1/me', { status: 200, body: { permissions } });
const list = (items: Product[], nextCursor: string | null = null) => answers.set('/api/v1/products', { status: 200, body: { items, nextCursor } });
const page = async (p: Record<string, string> = {}) => renderToStaticMarkup(await GoodsPage({ searchParams: Promise.resolve(p) }));
const product = async (id = ID) => renderToStaticMarkup(await ProductPage({ searchParams: Promise.resolve({ id }) }));
/** What the forms send, one answer for each. */
function sending(...replies: (Response | 'LOST')[]) {
  const out: Record<string, unknown>[] = [];
  vi.stubGlobal('fetch', (_url: string, init: RequestInit) => {
    out.push(JSON.parse(init.body as string) as Record<string, unknown>);
    const r = replies.shift()!;
    return r === 'LOST' ? Promise.reject(new TypeError('lost')) : Promise.resolve(r);
  });
  return out;
}
const ok = (body: object = { id: 'x' }) => Response.json(body);
const refused = (code: string, status = 409) => Response.json({ code }, { status });
const settled = () => new Promise((done) => setTimeout(done, 10));
beforeEach(() => {
  answers.clear();
  asked.length = 0;
  push.mockClear();
});
afterEach(() => vi.unstubAllGlobals());

describe('GDS-W2 the list of the goods', () => {
  it('goods with their variants, prices and what is left; the words of the shop are text', async () => {
    me('catalog.read', 'catalog.manage');
    list([P, { ...P, id: 'p2', name: 'Mũ', variants: [] }]);
    const html = await page();
    expect(html).toContain('Áo &lt;b&gt;thun&lt;/b&gt;');
    expect(html).toMatch(/AO-M \(Đỏ, M\).*150\.000 ₫.*Còn 17.*AO-L \(Đỏ, M\).*Ngừng bán.*class="error">Hết hàng.*Mũ.*Chưa có loại nào/);
    expect(html).toContain(`href="/app/goods/product?id=${ID}"`);
    expect(html).toContain('href="/app/goods/new"');
    expect(asked[0]).toBe('/api/v1/products?limit=50&status=active');
  });

  it('the search stands in the address, goes over the pages and into the other tab', async () => {
    me('catalog.read');
    list([P], ID);
    const html = await page({ q: 'áo & đỏ', status: 'archived' });
    expect(new URL(asked[0]!, 'http://x').searchParams.get('q')).toBe('áo & đỏ');
    expect(html).toMatch(/name="status" value="archived"/);
    expect(html).toMatch(/value="áo &amp; đỏ"/);
    expect(html).toMatch(/href="[^"]*status=active&amp;q=%C3%A1o\+%26\+%C4%91%E1%BB%8F"/);
    expect(html).toMatch(new RegExp(`href="[^"]*q=[^"]*cursor=${ID}"[^>]*>Trang sau`));
    expect(html, 'without the right to change goods there is no way to add one').not.toContain('/app/goods/new');
  });

  it('nothing found, nothing there, no right, no answer: each has its words', async () => {
    me('catalog.read');
    list([]);
    expect(await page({ q: 'xyz' })).toContain('Không thấy hàng nào có “xyz” trong mục “Đang bán”.');
    expect(await page()).toContain('Shop chưa có hàng nào.');
    answers.set('/api/v1/products', { status: 403, body: {} });
    expect(ids(await page())).toEqual(['page-forbidden']);
    answers.set('/api/v1/products', { status: 502, body: {} });
    expect(await page()).toContain('Không tải được danh sách hàng.');
  });
});

describe('GDS-W2 the page of a product', () => {
  it('whoever may change goods gets a form for the product, one for each variant and one for a new variant', async () => {
    me('catalog.read', 'catalog.manage');
    answers.set(`/api/v1/products/${ID}`, { status: 200, body: P });
    const html = await product();
    expect(ids(html)).toEqual(['product', 'variant-AO-M', 'variant-AO-L', 'new-variant']);
    expect(formOf(html, 'variant-AO-L')).toMatch(/Hết hàng.*Bán lại loại này/);
    expect(formOf(html, 'new-variant')).toMatch(/>Màu<.*>Size</);
  });

  it('whoever may only read gets no form; an id that is none never reaches the API', async () => {
    me('catalog.read');
    answers.set(`/api/v1/products/${ID}`, { status: 200, body: P });
    expect(ids(await product())).toEqual(['variants']);
    asked.length = 0;
    for (const id of ['../me', '', 'x']) expect(ids(await product(id))).toEqual(['product-not-found']);
    expect(asked).toEqual([]);
    me('catalog.read');
    expect(ids(renderToStaticMarkup(await NewProductPage()))).toEqual(['page-forbidden']);
  });
});

describe('GDS-W2 the forms while somebody works with them', () => {
  const within = (it: ReactNode) => createElement(KeepsTyped, null, it);
  const variantForm = (names: string[] = []) => {
    const s = onStage(VariantForm, { variant: V, names }, within);
    /** Types into a box; the boxes of a variant are in a component of their own. */
    const type = (key: string, text: string) => {
      const { fields } = s.parts().find((e) => 'fields' in e.props)!.props as unknown as { fields: Field[] };
      fields.find((f) => f.key === key)!.onChange(text);
      return s.look();
    };
    return { ...s, type };
  };

  it('pieces that come in: the form says what will be left, sends the change, and begins empty when the variant is new', async () => {
    const out = sending(ok());
    const s = variantForm(['Màu', 'Size']);
    expect(s.look(), 'nothing differs, so nothing can be saved').toMatch(/disabled="">Lưu loại này/);
    expect(s.type('stock', '+5')).toContain('lưu xong còn 22');
    await s.submit();
    expect(out).toMatchObject([{ name: 'edit-variant', id: 'v1', version: 4, body: { stockChange: 5 } }]);
    const html = s.show({ variant: { ...V, sellableQty: 22, version: 5 } });
    expect(html).toMatch(/Còn 22.*id="stock-v1"[^>]*value=""/);
    expect(html).toContain('Đã lưu.');
  });

  it('a lost answer, then the page of the new version: the pieces are not added a second time, and another price that was typed stays', async () => {
    const out = sending('LOST', refused('VERSION_CONFLICT', 412), ok());
    const s = variantForm();
    s.type('stock', '+5');
    s.type('price', '160000');
    expect(await s.submit()).toContain('Không nhận được phản hồi');
    expect(s.look(), 'nothing typed is gone').toMatch(/id="stock-v1"[^>]*value="\+5"/);
    expect(await s.submit()).toContain('Hàng này vừa thay đổi');
    expect(out.map((o) => o.version)).toEqual([4, 4]);
    // The first attempt was stored, with the price; then a colleague has put the price back.
    const html = s.show({ variant: { ...V, sellableQty: 22, version: 6 } });
    expect(html).toMatch(/id="stock-v1"[^>]*value=""/);
    expect(html).toMatch(/id="price-v1"[^>]*value="160000"/);
    await s.submit();
    expect(out[2]).toMatchObject({ version: 6 });
    expect(out[2]!.body, 'no pieces').toEqual({ price: '160000' });
  });

  it('what cannot be right is said before anything goes out', async () => {
    const out = sending();
    const s = variantForm();
    expect(s.type('stock', '-18')).toContain('Kho không còn đủ để bớt chừng đó.');
    await s.submit();
    expect(out).toEqual([]);
  });

  it('a product: only the new name goes out', async () => {
    const out = sending(ok());
    const s = onStage(ProductForm, { product: P }, within);
    await s.type('product-name', 'Áo mới');
    await s.submit();
    expect(out).toMatchObject([{ name: 'edit-product', id: ID, version: 2, body: { name: 'Áo mới' } }]);
    expect(out[0]!.body).toEqual({ name: 'Áo mới' });
  });

  it('a new product leads to its page; a SKU that is there already leads to the goods that have it', async () => {
    const out = sending(refused('SKU_ALREADY_EXISTS'), ok({ id: ID }));
    const s = onStage(NewProductForm, {});
    expect(await s.submit()).toContain('Nhập tên hàng.');
    expect(out).toEqual([]);
    await s.type('product-name', 'Mũ');
    // The boxes of a variant are in a component of their own.
    const fields = s.parts().find((e) => (e.props as { draft?: object }).draft)!.props as unknown as { draft: object; onChange: (d: object) => void };
    fields.onChange({ ...fields.draft, sku: 'MU-1', price: '90.000', stock: '10' });
    await s.press('Thêm một loại');
    expect(await s.submit(), 'the second one has no SKU yet').toContain('Loại 2: SKU');
    await s.press('Bỏ loại 2');
    await s.submit();
    expect(s.look()).toMatch(/SKU này đã có.*href="\/app\/goods\?q=MU-1"/);
    expect(push).not.toHaveBeenCalled();
    await s.submit();
    await settled();
    expect(push).toHaveBeenCalledWith(`/app/goods/product?id=${ID}`);
    expect(out[1]!.body).toEqual({ name: 'Mũ', description: null, variants: [{ sku: 'MU-1', attributes: {}, price: '90000', weightG: null, sellableQty: 10 }] });
  });

  it('a new variant: the form is empty again after it was stored, and not after a refusal', async () => {
    const out = sending(refused('SKU_ALREADY_EXISTS'), ok());
    const s = onStage(NewVariantForm, { productId: ID, names: ['Size'] }, within);
    const fields = () => s.parts().find((e) => (e.props as { draft?: object }).draft)!.props as unknown as { draft: { sku: string }; onChange: (d: object) => void };
    fields().onChange({ ...fields().draft, sku: 'AO-XL', price: '150000', stock: '3' });
    await s.submit();
    expect(fields().draft.sku).toBe('AO-XL');
    await s.submit();
    await settled();
    expect(fields().draft.sku).toBe('');
    expect(out).toHaveLength(2);
  });
});
