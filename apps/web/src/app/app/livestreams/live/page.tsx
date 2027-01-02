import Link from 'next/link';
import { fillPath, vnTime } from '../../../../lib/format';
import { leftText, priceText, productHref, variantText, type Product } from '../../../../lib/goods';
import { isUuid } from '../../../../lib/holds';
import { afterEndText, channelText, COMMENT_STATE_LABEL, LIVESTREAM_STATUS_LABEL, livestreamHref, LIVESTREAMS_PATH, shownComment, type Channel, type LiveCode, type Livestream } from '../../../../lib/livestreams';
import { api, type Me } from '../../../../lib/session';
import { KeepsTyped } from '../../change-requests/use-write';
import { CodeForm } from '../code-form';
import { CommentForm } from '../comment-form';
import { ReloadButton } from '../reload-button';
import { StartEnd } from '../start-end';

export const dynamic = 'force-dynamic';

type Comments = { items: Parameters<typeof shownComment>[0][]; nextCursor: string | null };

/** One livestream: its codes, its start and its end, and its comments with what came of them. */
export default async function LivestreamPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id, cursor } = await searchParams;
  const missing = <p role="alert" data-testid="livestream-not-found">Không tìm thấy phiên live này.</p>;
  if (typeof id !== 'string' || !isUuid(id)) return missing;
  const older = typeof cursor === 'string' && isUuid(cursor) ? cursor : null;
  const res = await api<Livestream & { lineup: LiveCode[] }>(fillPath('/api/v1/livestreams/{id}', { id }));
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền chạy phiên live.</p>;
  if (res.status === 404) return missing;
  if (res.status !== 200) return <p role="alert">Không tải được phiên live này. Tải lại trang.</p>;
  const live = res.body;
  const [me, channels, products, comments, runs] = await Promise.all([
    api<Me>('/api/v1/me'),
    api<{ items: Channel[] }>('/api/v1/livestream-channels'),
    Promise.all([...new Set(live.lineup.map((l) => l.productId))].map((p) => api<Product>(fillPath('/api/v1/products/{id}', { id: p })))),
    live.status === 'SCHEDULED' ? null : api<Comments>(`${fillPath('/api/v1/livestreams/{id}/comments', { id })}?order=newest&limit=50${older ? `&cursor=${older}` : ''}`),
    live.status === 'ENDED' ? api<{ items: { status: string }[] }>(fillPath('/api/v1/livestreams/{id}/consolidation-runs', { id })) : null,
  ]);
  const may = (permission: string) => me.status === 200 && me.body.permissions.includes(permission);
  const channel = channels.status === 200 ? channels.body.items.find((c) => c.id === live.socialAccountId) : undefined;
  const goodsOf = (l: LiveCode) => products.find((p) => p.status === 200 && p.body.id === l.productId)?.body;
  return (
    <KeepsTyped key={id}>
      <p>
        <Link href={LIVESTREAMS_PATH}>← Các phiên live</Link>
      </p>
      <h1>{live.title}</h1>
      <p data-testid="live-state">
        <span className="badge">{LIVESTREAM_STATUS_LABEL[live.status]}</span> {channels.status === 200 && channelText(channel)}
        {live.status === 'SCHEDULED' && live.scheduledAt && ` · dự kiến ${vnTime(live.scheduledAt)}`}
        {live.startedAt && ` · bắt đầu ${vnTime(live.startedAt)}`}
        {live.endedAt && ` · kết thúc ${vnTime(live.endedAt)}`}
      </p>
      {live.status !== 'ENDED' && <StartEnd livestream={{ id, status: live.status }} codes={live.lineup.length} />}
      {live.status === 'ENDED' && (
        <section className="card" data-testid="after-end" aria-label="Sau phiên live">
          <p>{runs?.status === 200 ? afterEndText(runs.body.items) : 'Chưa xem được hệ thống đã chia hàng xong chưa. Tải lại trang.'}</p>
          <p>
            {may('orders.read') && <Link href="/app/orders">Đơn hàng</Link>} {may('orders.manage') && <Link href="/app/review-queue">Bình luận chờ xử lý</Link>} {may('batches.read') && <Link href="/app/batches">Duyệt đơn xuất</Link>}
          </p>
          <ReloadButton text="Tải lại" />
        </section>
      )}
      {live.status === 'LIVE' && <CommentForm livestreamId={id} />}
      {comments && (
        <>
          <h2>Bình luận</h2>
          <p className="muted">Mới nhất trước. Trang không tự tải lại.</p>
          <p>
            <ReloadButton text="Xem bình luận mới" />
          </p>
          {comments.status !== 200 ? (
            <p role="alert">Không tải được bình luận. Tải lại trang.</p>
          ) : comments.body.items.length === 0 ? (
            <p data-testid="comments-empty">{older ? 'Không còn bình luận nào cũ hơn.' : 'Chưa có bình luận nào.'}</p>
          ) : (
            <div className="table-wrap">
              <table data-testid="comments">
                <thead>
                  <tr>
                    <th>Khách</th>
                    <th>Bình luận</th>
                    <th>Kết quả</th>
                    <th>Lúc</th>
                  </tr>
                </thead>
                <tbody>
                  {comments.body.items.map(shownComment).map((c, n) => (
                    <tr key={n}>
                      <td>{c.name}</td>
                      <td>{c.text}</td>
                      <td>{c.state === 'NEEDS_REVIEW' && may('orders.manage') ? <Link href="/app/review-queue">{COMMENT_STATE_LABEL[c.state]}</Link> : (COMMENT_STATE_LABEL[c.state] ?? '—')}</td>
                      <td>{vnTime(c.at)}</td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          <nav aria-label="Phân trang" data-testid="comment-pages">
            {older && <Link href={livestreamHref(id)}>« Mới nhất</Link>} {comments.status === 200 && comments.body.nextCursor && <Link href={`${livestreamHref(id)}&cursor=${comments.body.nextCursor}`}>Cũ hơn »</Link>}
          </nav>
        </>
      )}
      <h2>Mã live</h2>
      {live.lineup.length === 0 ? (
        <p data-testid="codes-empty">Chưa có mã nào. Khách ghi mã trong bình luận thì hệ thống mới biết đặt hàng gì.</p>
      ) : (
        <div className="table-wrap">
          <table data-testid="codes">
            <thead>
              <tr>
                <th>Mã</th>
                <th>Hàng</th>
                <th>Giá</th>
                <th>Trong kho</th>
              </tr>
            </thead>
            <tbody>
              {live.lineup.map((l) => {
                const p = goodsOf(l);
                const sold = p?.status === 'active' ? p.variants.filter((v) => v.status === 'active') : [];
                return (
                  <tr key={l.id}>
                    <td>
                      <strong>{l.liveCode}</strong>
                    </td>
                    {p ? (
                      <>
                        <td>
                          <Link href={productHref(p.id)}>{p.name}</Link> {sold.length === 0 && <span className="badge">Ngừng bán</span>}
                        </td>
                        <td className="price">{priceText(sold)}</td>
                        <td>
                          {sold.map((v) => (
                            <div key={v.id} className={v.sellableQty > 0 ? undefined : 'error'}>
                              {variantText(v)}: {leftText(v.sellableQty)}
                            </div>
                          ))}
                        </td>
                      </>
                    ) : (
                      <td colSpan={3} className="muted">
                        Chưa tải được hàng này.
                      </td>
                    )}
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>
      )}
      {live.status !== 'ENDED' && <CodeForm livestreamId={id} taken={live.lineup.map(({ liveCode }) => ({ liveCode }))} />}
    </KeepsTyped>
  );
}
