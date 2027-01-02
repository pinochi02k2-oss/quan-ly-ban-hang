'use client';

import { useRef, useState } from 'react';
import { commentsBody, LINE_PROBLEM_TEXT, lineProblem, linesOfPaste, mayBeStored, MOST_LINES, NO_LINE, typedText, withPasted, type TypedLine } from '../../../lib/livestreams';
import { WriteNote } from '../change-requests/use-write';
import { useGoodsWrite } from '../goods/use-goods-write';

/**
 * Types comments into a running livestream, line by line or pasted. Pasted text becomes lines first, so what somebody looks at is what goes
 * out. After a lost answer the lines stay as they are until they have gone out once more: the same lines with the same key are stored once.
 */
export function CommentForm({ livestreamId }: { livestreamId: string }) {
  const { busy, note, send } = useGoodsWrite('type-comments', livestreamId);
  const [lines, setLines] = useState<TypedLine[]>([NO_LINE]);
  const [pasted, setPasted] = useState('');
  /** Where the next comment begins. During a livestream somebody types one after the other without the mouse. */
  const firstName = useRef<HTMLInputElement>(null);
  const fixed = note !== null && !note.ok && mayBeStored(note.code);
  const still = busy || fixed;
  const body = commentsBody(lines);
  const set = (n: number, to: Partial<TypedLine>) => setLines((before) => before.map((l, at) => (at === n ? { ...l, ...to } : l)));
  return (
    <section className="card" data-testid="comment-form" aria-label="Nhập bình luận">
      <h2>Nhập bình luận</h2>
      <p className="muted">Ghi tên khách đúng như trên nền tảng. Hai khách trùng tên thì hệ thống coi là một người.</p>
      <form
        aria-label="Các bình luận"
        onSubmit={(e) => {
          e.preventDefault();
          if (body)
            void send(body, { done: (a) => typedText({ ordered: a.ordered ?? 0, review: a.review ?? 0, noIntent: a.noIntent ?? 0 }) }).then((done) => {
              if (!done) return;
              setLines([NO_LINE]);
              firstName.current?.focus();
            });
        }}
      >
        {lines.map((l, n) => {
          const problem = lineProblem(l);
          return (
            <div key={n} className="beside" role="group" aria-label={`Bình luận ${n + 1}`}>
              <div>
                <label htmlFor={`name-${n}`}>Tên khách</label>
                <input id={`name-${n}`} ref={n === 0 ? firstName : undefined} autoComplete="off" readOnly={still} value={l.name} onChange={(e) => set(n, { name: e.target.value })} />
              </div>
              <div>
                <label htmlFor={`text-${n}`}>Bình luận</label>
                <input id={`text-${n}`} autoComplete="off" readOnly={still} value={l.text} onChange={(e) => set(n, { text: e.target.value })} />
              </div>
              {problem && <p className="error">{LINE_PROBLEM_TEXT[problem]}</p>}
              {lines.length > 1 && (
                <div>
                  <button type="button" className="secondary" disabled={still} aria-label={`Bỏ bình luận ${n + 1}`} onClick={() => setLines(lines.filter((_, at) => at !== n))}>
                    Bỏ dòng
                  </button>
                </div>
              )}
            </div>
          );
        })}
        <div className="buttons">
          <button type="button" className="secondary" disabled={still || lines.length >= MOST_LINES} onClick={() => setLines([...lines, NO_LINE])}>
            Thêm dòng
          </button>
          <button type="submit" disabled={busy || body === null}>
            {fixed ? 'Gửi lại' : body && body.comments.length > 1 ? `Gửi ${body.comments.length} bình luận` : 'Gửi bình luận'}
          </button>
        </div>
        {fixed && <p className="muted">Các dòng trên chưa sửa được cho tới khi gửi lại xong. Gửi lại không làm khách bị lên đơn hai lần.</p>}
        <WriteNote note={note} />
      </form>
      <details>
        <summary>Dán nhiều bình luận một lúc</summary>
        <label htmlFor="pasted">Mỗi dòng một bình luận, ghi &quot;tên: bình luận&quot;, ai viết trước để trên</label>
        <textarea id="pasted" rows={6} readOnly={still} value={pasted} onChange={(e) => setPasted(e.target.value)} />
        <button
          type="button"
          className="secondary"
          disabled={still || !pasted.trim()}
          onClick={() => {
            const before = withPasted(lines, []);
            const { lines: more, rest } = linesOfPaste(pasted, MOST_LINES - before.length);
            setLines(withPasted(before, more));
            setPasted(rest);
          }}
        >
          Tách thành từng dòng để xem lại
        </button>
        <p className="muted">Chưa gửi gì cả: các dòng hiện ở trên để xem lại và sửa. Mỗi lần gửi được {MOST_LINES} bình luận, phần thừa vẫn nằm trong ô này.</p>
      </details>
    </section>
  );
}
