import Link from 'next/link';
import { formatVnd } from '../../../lib/format';
import { GOODS_PATH, GOODS_TABS, goodsListQuery, isSold, leftText, productHref, variantText, type Product } from '../../../lib/goods';
import { firstPageHref, nextPageHref } from '../../../lib/reconciliation-lists';
import { api, type Me } from '../../../lib/session';

export const dynamic = 'force-dynamic';

/** The goods of the shop by name, with a search over all of them. */
export default async function GoodsPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const query = goodsListQuery(await searchParams);
  const [res, me] = await Promise.all([api<{ items: Product[]; nextCursor: string | null }>(`/api/v1/products?limit=50&${query.toString()}`), api<Me>('/api/v1/me')]);
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem hàng hoá.</p>;
  if (res.status !== 200) return <p role="alert">Không tải được danh sách hàng. Tải lại trang.</p>;
  const mayChange = me.status === 200 && me.body.permissions.includes('catalog.manage');
  const { items, nextCursor } = res.body;
  const words = query.get('q');
  const tab = query.get('status') as Product['status'];
  const next = nextPageHref(GOODS_PATH, query, nextCursor);
  const none = query.has('cursor') ? 'Trang này không còn hàng nào.' : words ? `Không thấy hàng nào có “${words}” trong mục “${GOODS_TABS[tab]}”.` : tab === 'archived' ? 'Chưa có hàng nào ngừng bán.' : 'Shop chưa có hàng nào.';
  return (
    <>
      <h1>Hàng hoá</h1>
      {mayChange && (
        <p>
          <Link href={`${GOODS_PATH}/new`}>+ Thêm hàng mới</Link>
        </p>
      )}
      <form className="card" role="search" aria-label="Tìm hàng" action={GOODS_PATH}>
        <input type="hidden" name="status" value={tab} />
        <label htmlFor="goods-q">Tìm theo tên, SKU, màu, size (không cần dấu)</label>
        <input id="goods-q" name="q" type="search" maxLength={100} defaultValue={words ?? ''} />
        <button type="submit">Tìm hàng</button>
      </form>
      <p className="filters" data-testid="goods-tabs">
        {Object.entries(GOODS_TABS).map(([status, text]) => (
          <Link key={status} href={`${GOODS_PATH}?${new URLSearchParams({ status, ...(words ? { q: words } : {}) }).toString()}`} className={status === tab ? 'badge active' : 'badge'} aria-current={status === tab ? 'page' : undefined}>
            {text}
          </Link>
        ))}
      </p>
      {items.length === 0 ? (
        <p data-testid="goods-empty">{none}</p>
      ) : (
        <div className="table-wrap">
          <table data-testid="goods-table">
            <thead>
              <tr>
                <th>Hàng</th>
                <th>Loại</th>
                <th>Giá</th>
                <th>Trong kho</th>
              </tr>
            </thead>
            {items.map((p) => (
              <tbody key={p.id}>
                {(p.variants.length > 0 ? p.variants : [null]).map((v, n) => (
                  <tr key={v?.id ?? p.id}>
                    {n === 0 && (
                      <td rowSpan={Math.max(p.variants.length, 1)}>
                        <Link href={productHref(p.id)}>{p.name}</Link>
                      </td>
                    )}
                    {v ? (
                      <>
                        <td>
                          {variantText(v)} {p.status === 'active' && !isSold(p, v) && <span className="badge">Ngừng bán</span>}
                        </td>
                        <td className="price">{formatVnd(v.price)}</td>
                        <td className={v.sellableQty > 0 ? undefined : 'error'}>{leftText(v.sellableQty)}</td>
                      </>
                    ) : (
                      <td colSpan={3} className="muted">
                        Chưa có loại nào nên chưa bán được.
                      </td>
                    )}
                  </tr>
                ))}
              </tbody>
            ))}
          </table>
        </div>
      )}
      <nav aria-label="Phân trang" data-testid="goods-pages">
        {query.has('cursor') && <Link href={firstPageHref(GOODS_PATH, query)}>« Trang đầu</Link>} {next && <Link href={next}>Trang sau »</Link>}
      </nav>
    </>
  );
}
