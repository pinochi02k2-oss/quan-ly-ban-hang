'use client';

import { useRef, useState } from 'react';
import type { FoundProduct } from '../../../lib/goods';
import { typedCode, type LiveCode } from '../../../lib/livestreams';
import { WriteNote } from '../change-requests/use-write';
import { useGoodsWrite } from '../goods/use-goods-write';
import { AskFirst } from '../review-queue/ask-first';

interface Found {
  items: FoundProduct[];
  more: boolean;
}

/** Gives goods a code in a livestream. Nobody can take a code back, so the form shows in full words what it will stand for, and asks. */
export function CodeForm({ livestreamId, taken }: { livestreamId: string; taken: Pick<LiveCode, 'liveCode'>[] }) {
  const { busy, note, send } = useGoodsWrite('add-code', livestreamId);
  const [typed, setTyped] = useState('');
  const [words, setWords] = useState('');
  const [found, setFound] = useState<Found | 'LOST' | null>(null);
  const [productId, setProductId] = useState('');
  const turn = useRef(0);
  const code = typedCode(typed);
  const isTaken = code !== null && taken.some((t) => t.liveCode === code);
  const goods = found && found !== 'LOST' ? found.items.find((p) => p.id === productId) : undefined;
  async function find() {
    const q = words.trim();
    if (!q) return;
    const mine = (turn.current += 1);
    const answer: Found | 'LOST' = await fetch(`/bff/goods-and-live?${new URLSearchParams({ what: 'goods', q }).toString()}`)
      .then(async (r) => (r.ok ? ((await r.json()) as Found) : 'LOST'))
      .catch(() => 'LOST');
    if (mine !== turn.current) return;
    setFound(answer);
    setProductId(answer !== 'LOST' && answer.items.length === 1 ? answer.items[0]!.id : '');
  }
  const said = found === null ? '' : found === 'LOST' ? 'Không tìm được lúc này. Thử lại.' : found.items.length === 0 ? 'Không thấy hàng nào đang bán.' : found.more ? 'Có nhiều hàng quá. Gõ thêm chữ để thu hẹp.' : `Thấy ${found.items.length} hàng.`;
  return (
    <section className="card" data-testid="code-form" aria-label="Thêm mã live">
      <h3>Thêm mã live</h3>
      <form
        role="search"
        aria-label="Tìm hàng cho mã live"
        onSubmit={(e) => {
          e.preventDefault();
          void find();
        }}
      >
        <label htmlFor="code-goods">Tìm hàng theo tên, SKU, màu, size (không cần dấu)</label>
        <input id="code-goods" type="search" maxLength={100} value={words} onChange={(e) => setWords(e.target.value)} />
        <button type="submit" className="secondary">
          Tìm hàng
        </button>
        <p role="status" className="muted">
          {said}
        </p>
      </form>
      {found && found !== 'LOST' && found.items.length > 0 && (
        <>
          <label htmlFor="code-product">Hàng</label>
          <select id="code-product" value={productId} onChange={(e) => setProductId(e.target.value)}>
            <option value="">Chọn hàng</option>
            {found.items.map((p) => (
              <option key={p.id} value={p.id}>
                {p.name}
              </option>
            ))}
          </select>
        </>
      )}
      {goods && (
        <div data-testid="code-goods-shown">
          <p>
            <strong>{goods.name}</strong>
          </p>
          {goods.variants.length > 0 ? (
            <ul>
              {goods.variants.map((v) => (
                <li key={v}>{v}</li>
              ))}
            </ul>
          ) : (
            <p className="error">Hàng này chưa có loại nào đang bán, nên bình luận có mã này sẽ phải chờ người xử lý.</p>
          )}
        </div>
      )}
      <label htmlFor="code-typed">Mã live (1 tới 3 chữ cái rồi tới số, ví dụ A12)</label>
      <input id="code-typed" maxLength={7} autoComplete="off" autoCapitalize="characters" value={typed} onChange={(e) => setTyped(e.target.value)} />
      {typed.trim() !== '' && code === null && <p className="error">Mã phải có 1 tới 3 chữ cái không dấu rồi tới 1 tới 4 chữ số, ví dụ A12.</p>}
      {isTaken && <p className="error">Mã {code} đã dùng trong phiên live này. Đặt mã khác.</p>}
      {goods && code && !isTaken && (
        <AskFirst
          label={`Lưu mã ${code}`}
          question={`Khách ghi ${code} là đặt “${goods.name}”. Lưu rồi thì không sửa và không xoá được. Đúng hàng chưa?`}
          yes="Đúng, lưu mã"
          busy={busy}
          onYes={() =>
            void send({ liveCode: code, productId: goods.id }, { done: `Đã lưu mã ${code} cho “${goods.name}”.` }).then((done) => {
              if (!done) return;
              setTyped('');
              setWords('');
              setFound(null);
              setProductId('');
            })
          }
        />
      )}
      <WriteNote note={note} />
    </section>
  );
}
