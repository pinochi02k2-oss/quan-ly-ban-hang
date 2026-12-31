'use client';

import { useState } from 'react';
import { GOODS_PROBLEM_TEXT, goodsBody, goodsDraft, goodsText, noGoodsText, reviewErrorText, shortText, wayText, type ReviewDetail, type WayNow } from '../../../../lib/review-queue';
import { useWrite, WriteNote } from '../../change-requests/use-write';

/** The goods that a person makes out of the comment. What is filled in is only what LSC is sure of, or a guess of the AI that says so. */
export function GoodsForm({ review, now }: { review: ReviewDetail; now: WayNow }) {
  const { busy, note, send } = useWrite('resolve-review', review.id, reviewErrorText);
  const [draft, setDraft] = useState(() => goodsDraft(review.suggestion));
  const set = (change: Partial<typeof draft>) => setDraft((d) => ({ ...d, ...change }));
  const { text, button } = wayText(now, review.orders);
  const asked = goodsBody(review, draft);
  const short = 'body' in asked ? shortText(asked.goods.stock, asked.quantity, now.waitsForStock) : null;
  const guessed = review.suggestion?.by === 'AI' && review.suggestion.variantId === draft.variantId;
  const choice = review.goods.filter((g) => g.allowed);
  if (choice.length === 0)
    return (
      <section className="card" aria-label="Lên đơn từ bình luận" data-testid="no-goods">
        <h2>Lên đơn</h2>
        <p>{noGoodsText(now)}</p>
      </section>
    );
  return (
    <form
      className="card"
      data-testid="goods-form"
      aria-label="Lên đơn từ bình luận"
      onSubmit={(e) => {
        e.preventDefault();
        if ('body' in asked) void send(asked.body, { done: 'Đã lên đơn.' });
      }}
    >
      <h2>Lên đơn</h2>
      <p data-testid="goods-way">{text}</p>
      <label htmlFor="goods">Hàng</label>
      <select id="goods" value={draft.variantId} onChange={(e) => set({ variantId: e.target.value })}>
        <option value="">Chọn hàng</option>
        {choice.map((g) => (
          <option key={g.variantId} value={g.variantId}>
            {goodsText(g)}
          </option>
        ))}
      </select>
      {guessed && <p className="muted">Hàng này do AI đoán. Đọc lại bình luận trước khi bấm.</p>}
      <label htmlFor="goods-quantity">Số lượng</label>
      <input id="goods-quantity" inputMode="numeric" value={draft.quantity} onChange={(e) => set({ quantity: e.target.value })} />
      {now.way === 'NEW_ORDER' && (
        <>
          <label htmlFor="goods-reason">Lý do mở thêm đơn (ít nhất 3 ký tự, không ghi số điện thoại hay e-mail)</label>
          <input id="goods-reason" value={draft.reason} maxLength={500} onChange={(e) => set({ reason: e.target.value })} />
        </>
      )}
      {'problem' in asked && (
        <p className="muted" data-testid="form-problem">
          {GOODS_PROBLEM_TEXT[asked.problem]}
        </p>
      )}
      {short && <p className="error">{short}</p>}
      <button type="submit" disabled={busy || 'problem' in asked || (short !== null && !now.waitsForStock)}>
        {button}
      </button>
      <WriteNote note={note} />
    </form>
  );
}
