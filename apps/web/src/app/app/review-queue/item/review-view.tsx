import Link from 'next/link';
import { label, vnTime } from '../../../../lib/format';
import { editHref } from '../../../../lib/order-edit';
import { ORDER_STATUS_LABEL } from '../../../../lib/holds';
import { confirmedText, lacksText, linesOf, lineText, ORDER_REFUSAL_LABEL, orderToChange, outcomeText, reasonsText, warningsOf, wayText, type BuyerOrder, type GoodsChoice, type ReviewDetail } from '../../../../lib/review-queue';
import { KeepsTyped } from '../../change-requests/use-write';
import { DismissForm } from './dismiss-form';
import { GoodsForm } from './goods-form';
import { OrderLines } from './order-lines';

/** One comment with everything that a person needs to decide about it. `by` is who closed it; `nextId` is another one that waits. */
export function ReviewView({ review: r, by, nextId }: { review: ReviewDetail; by: string; nextId: string | null }) {
  const { comment, outcome, now } = r;
  const got = r.orders.find((o) => o.id === outcome?.orderId);
  const lacks = got && lacksText(got);
  return (
    <>
      <h1>Bình luận của {comment.authorName}</h1>
      <section className="card" aria-label="Bình luận" data-testid="review-comment">
        <blockquote data-testid="review-text">{comment.erased ? 'Nội dung bình luận đã được xoá.' : comment.rawText}</blockquote>
        {comment.edits.map((e, n) => (
          <p key={n} className="muted">
            Trước khi sửa lúc {vnTime(e.editedAt)}: “{e.previousText}”
          </p>
        ))}
        <p className="muted">
          {r.livestream.title} · {vnTime(comment.orderKey)}
        </p>
        <p data-testid="review-state">{outcome ? `${outcomeText(outcome)} · ${r.resolvedAt ? vnTime(r.resolvedAt) : ''}${r.resolvedBy ? `, ${by} xử lý` : ''}` : `Vì sao chờ: ${reasonsText(r.reasons)}`}</p>
        {outcome?.note && <p className="muted">Ghi chú: {outcome.note}</p>}
        {outcome?.orderId && (
          <p>
            <Link href={`/app/orders/${outcome.orderId}`} data-testid="review-order">
              Mở đơn đã nhận hàng →
            </Link>
            {lacks && (
              <>
                {' '}
                Đơn này chưa gửi được: {lacks}. <Link href={editHref(outcome.orderId)}>Sửa đơn →</Link>
              </>
            )}
          </p>
        )}
        {outcome && (
          <p>
            {nextId ? (
              <Link href={`/app/review-queue/item?id=${nextId}`} data-testid="next-review">
                Bình luận chờ tiếp theo →
              </Link>
            ) : (
              'Không còn bình luận nào đang chờ.'
            )}
          </p>
        )}
      </section>
      {warningsOf(r).map((w) => (
        <p key={w} role="status" className="error">
          {w}
        </p>
      ))}

      {r.orders.length > 0 && (
        <>
          <h2>Đơn của khách trong phiên live này</h2>
          {r.orders.map((o) => (
            <OrderCard key={o.id} order={o} goods={r.goods} change={o.id === orderToChange(r)} />
          ))}
        </>
      )}
      {now && (now.way === 'BY_HAND' ? <p data-testid="goods-way">{wayText(now, r.orders).text}</p> : <GoodsForm key={comment.editSeq} review={r} now={now} />)}
      {now && <DismissForm review={r} />}
    </>
  );
}

/** An order that takes goods can be changed right here; `change` when that is the next step. For one that a carrier has, its own page has the request. */
function OrderCard({ order: o, goods, change }: { order: BuyerOrder; goods: GoodsChoice[]; change: boolean }) {
  const again = confirmedText(o.status);
  const lacks = lacksText(o);
  return (
    <section className="card" aria-label={`Đơn thứ ${o.no}`} data-testid={`buyer-order-${o.no}`}>
      <h3>
        <Link href={`/app/orders/${o.id}`}>Đơn thứ {o.no}</Link> <span className="badge">{label(ORDER_STATUS_LABEL, o.status)}</span>
      </h3>
      <p className="muted">
        Tạo lúc {vnTime(o.createdAt)}
        {lacks && ` · ${lacks}`}
      </p>
      <ul>
        {linesOf(o).map((l) => (
          <li key={l.id}>{lineText(l)}</li>
        ))}
      </ul>
      {o.refusal ? (
        <p>{label(ORDER_REFUSAL_LABEL, o.refusal)}</p>
      ) : (
        <details open={change}>
          <summary>Sửa hàng trong đơn này</summary>
          {again && <p>{again}</p>}
          <p>
            <Link href={editHref(o.id)}>Nhập địa chỉ, phí giao, giảm giá, ghi chú →</Link>
          </p>
          <KeepsTyped>
            <OrderLines order={o} goods={goods} />
          </KeepsTyped>
        </details>
      )}
    </section>
  );
}
