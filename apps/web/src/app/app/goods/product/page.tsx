import Link from 'next/link';
import { fillPath, formatVnd } from '../../../../lib/format';
import { attributeNames, GOODS_PATH, leftText, variantText, type Product } from '../../../../lib/goods';
import { isUuid } from '../../../../lib/holds';
import { api, type Me } from '../../../../lib/session';
import { KeepsTyped } from '../../change-requests/use-write';
import { NewVariantForm } from '../new-variant-form';
import { ProductForm } from '../product-form';
import { VariantForm } from '../variant-form';

export const dynamic = 'force-dynamic';

/** One product with its variants. Who may not change goods reads the same without forms. */
export default async function ProductPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await searchParams;
  const missing = <p role="alert" data-testid="product-not-found">Không tìm thấy hàng này.</p>;
  if (typeof id !== 'string' || !isUuid(id)) return missing;
  const [res, me] = await Promise.all([api<Product>(fillPath('/api/v1/products/{id}', { id })), api<Me>('/api/v1/me')]);
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem hàng hoá.</p>;
  if (res.status === 404) return missing;
  if (res.status !== 200) return <p role="alert">Không tải được hàng này. Tải lại trang.</p>;
  const p = res.body;
  const mayChange = me.status === 200 && me.body.permissions.includes('catalog.manage');
  const names = attributeNames(p.variants);
  return (
    <KeepsTyped key={id}>
      <p>
        <Link href={GOODS_PATH}>← Hàng hoá</Link>
      </p>
      <h1>
        {p.name} {p.status === 'archived' && <span className="badge">Ngừng bán</span>}
      </h1>
      {mayChange ? <ProductForm product={p} /> : p.description && <p>{p.description}</p>}
      <h2>Các loại</h2>
      {p.variants.length === 0 && <p>Chưa có loại nào nên chưa bán được.</p>}
      {mayChange ? (
        <>
          {p.variants.length > 0 && (
            <p className="muted">
              Số trong kho là số chưa có đơn nào lấy. Đếm lại kho thì gõ phần chênh lệch, không gõ tổng số. Giá mới chỉ tính cho hàng đặt từ lúc đổi; đơn đã có giữ giá cũ.
            </p>
          )}
          {p.variants.map((v) => (
            <VariantForm key={v.id} variant={v} names={names} />
          ))}
          <h2>Thêm một loại</h2>
          <NewVariantForm productId={p.id} names={names} />
        </>
      ) : (
        p.variants.length > 0 && (
          <div className="table-wrap">
            <table data-testid="variants">
              <thead>
                <tr>
                  <th>Loại</th>
                  <th>Giá</th>
                  <th>Trong kho</th>
                </tr>
              </thead>
              <tbody>
                {p.variants.map((v) => (
                  <tr key={v.id}>
                    <td>
                      {variantText(v)} {v.status === 'archived' && <span className="badge">Ngừng bán</span>}
                    </td>
                    <td className="price">{formatVnd(v.price)}</td>
                    <td>{leftText(v.sellableQty)}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )
      )}
    </KeepsTyped>
  );
}
