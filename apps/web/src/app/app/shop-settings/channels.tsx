'use client';

import { useState } from 'react';
import { channelText, type Channel } from '../../../lib/livestreams';
import { WriteNote } from '../change-requests/use-write';
import { useGoodsWrite } from '../goods/use-goods-write';
import { AskFirst } from '../review-queue/ask-first';

export function NewChannelForm() {
  const { busy, note, send } = useGoodsWrite('new-channel');
  const [name, setName] = useState('');
  return (
    <form
      data-testid="new-channel"
      aria-label="Thêm kênh nhập tay"
      onSubmit={(e) => {
        e.preventDefault();
        if (name.trim()) void send({ displayName: name.trim() }, { done: 'Đã thêm kênh.' }).then((done) => done && setName(''));
      }}
    >
      <h3>Thêm kênh nhập tay</h3>
      <p className="muted">Dùng cho phiên live mà người của shop tự gõ hoặc dán bình luận vào. Chưa nối thẳng với Facebook hay TikTok được.</p>
      <label htmlFor="channel-name">Tên kênh, ví dụ Facebook cửa hàng</label>
      <input id="channel-name" maxLength={200} value={name} onChange={(e) => setName(e.target.value)} />
      <button type="submit" disabled={busy || !name.trim()}>
        Thêm kênh
      </button>
      <WriteNote note={note} />
    </form>
  );
}

export function ChannelRow({ channel }: { channel: Channel }) {
  const { busy, note, send } = useGoodsWrite('end-channel', channel.id);
  return (
    <li data-testid="channel">
      {channelText(channel)}{' '}
      <AskFirst
        label="Ngừng dùng"
        name={`Ngừng dùng kênh ${channel.name}`}
        question={`Ngừng dùng kênh “${channel.name}”? Các phiên live cũ vẫn còn, nhưng không tạo phiên mới trên kênh này được nữa và không dùng lại được.`}
        yes="Ngừng dùng"
        busy={busy}
        onYes={() => void send({}, { done: 'Đã ngừng dùng kênh này.' })}
      />
      <WriteNote note={note} />
    </li>
  );
}
