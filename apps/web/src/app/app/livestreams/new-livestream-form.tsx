'use client';

import Link from 'next/link';
import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { channelText, livestreamBody, livestreamHref, madeBefore, type Channel, type Livestream } from '../../../lib/livestreams';
import { WriteNote } from '../change-requests/use-write';
import { useGoodsWrite } from '../goods/use-goods-write';

/** The livestreams that are there now, or null when they did not come. */
const livestreamsNow = (): Promise<Livestream[] | null> =>
  fetch('/bff/goods-and-live?what=livestreams')
    .then((r) => (r.ok ? (r.json() as Promise<{ items: Livestream[] }>) : null))
    .then((b) => b?.items ?? null)
    .catch(() => null);

/**
 * A new livestream. Nothing of the API refuses a second one that is just like the first. So after a press whose answer got lost the form looks
 * for it in the list before it sends again, and shows the one that is there.
 */
export function NewLivestreamForm({ channels }: { channels: Channel[] }) {
  const router = useRouter();
  const { busy, note, refuse, send } = useGoodsWrite('new-livestream');
  const [draft, setDraft] = useState({ title: '', channelId: channels.length === 1 ? channels[0]!.id : '', at: '' });
  const [there, setThere] = useState<Livestream | null>(null);
  const [looking, setLooking] = useState(false);
  /** When the press was whose answer nobody has seen. */
  const unsure = useRef<number | null>(null);
  const body = livestreamBody(draft);
  const change = (to: Partial<typeof draft>) => {
    setThere(null);
    setDraft({ ...draft, ...to });
  };
  async function make(another = false) {
    if (!body || looking) return;
    if (unsure.current !== null && !another) {
      setLooking(true);
      const list = await livestreamsNow();
      setLooking(false);
      // Without the list nobody knows, so nothing goes out.
      if (!list) return refuse('LIST_LOST');
      const made = madeBefore(list, draft, unsure.current);
      if (made) return setThere(made);
    }
    unsure.current ??= Date.now();
    const done = await send(body, { done: 'Đã tạo phiên live.' });
    if (!done?.id) return;
    unsure.current = null;
    router.push(livestreamHref(done.id));
  }
  return (
    <form
      className="card"
      data-testid="new-livestream"
      aria-label="Phiên live mới"
      onSubmit={(e) => {
        e.preventDefault();
        void make();
      }}
    >
      <h2>Phiên live mới</h2>
      <label htmlFor="live-title">Tên phiên live</label>
      <input id="live-title" maxLength={200} value={draft.title} onChange={(e) => change({ title: e.target.value })} />
      <label htmlFor="live-channel">Kênh bán</label>
      <select id="live-channel" value={draft.channelId} onChange={(e) => change({ channelId: e.target.value })}>
        <option value="">Chọn kênh</option>
        {channels.map((c) => (
          <option key={c.id} value={c.id}>
            {channelText(c)}
          </option>
        ))}
      </select>
      <label htmlFor="live-at">Giờ live dự kiến, giờ Việt Nam (không bắt buộc)</label>
      <input id="live-at" type="datetime-local" value={draft.at} onChange={(e) => change({ at: e.target.value })} />
      <p className="muted">Tên, kênh và giờ không sửa được sau khi tạo.</p>
      <button type="submit" disabled={busy || looking || body === null}>
        Tạo phiên live
      </button>
      {there ? (
        <div role="alert" data-testid="made-before">
          <p>
            Vừa có phiên “{there.title}” được tạo trên kênh này, có lẽ từ lần bấm trước của bạn. <Link href={livestreamHref(there.id)}>Mở phiên này</Link>
          </p>
          <button type="button" className="secondary" disabled={busy} onClick={() => void make(true)}>
            Vẫn tạo thêm một phiên nữa
          </button>
        </div>
      ) : (
        <WriteNote note={note} />
      )}
    </form>
  );
}
