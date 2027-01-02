import Link from 'next/link';
import { vnTime } from '../../../lib/format';
import { channelText, LIVESTREAM_STATUS_LABEL, livestreamHref, type Channel, type Livestream } from '../../../lib/livestreams';
import { api, type Me } from '../../../lib/session';
import { KeepsTyped } from '../change-requests/use-write';
import { NewLivestreamForm } from './new-livestream-form';

export const dynamic = 'force-dynamic';

/** The livestreams of the shop, the newest first, and the form for one more. */
export default async function LivestreamsPage() {
  const [res, channels, me] = await Promise.all([
    api<{ items: Livestream[] }>('/api/v1/livestreams?limit=200'),
    api<{ items: Channel[] }>('/api/v1/livestream-channels'),
    api<Me>('/api/v1/me'),
  ]);
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền chạy phiên live.</p>;
  if (res.status !== 200 || channels.status !== 200) return <p role="alert">Không tải được các phiên live. Tải lại trang.</p>;
  const { items } = res.body;
  const channelOf = (l: Livestream) => channels.body.items.find((c) => c.id === l.socialAccountId);
  const maySet = me.status === 200 && me.body.permissions.includes('integrations.manage');
  return (
    <KeepsTyped>
      <h1>Livestream</h1>
      {channels.body.items.length > 0 ? (
        <NewLivestreamForm channels={channels.body.items} />
      ) : (
        <p className="card" data-testid="no-channel">
          Shop chưa có kênh bán nào nên chưa tạo được phiên live. {maySet ? <Link href="/app/shop-settings">Thêm kênh ở trang Cài đặt shop →</Link> : 'Nhờ chủ shop hoặc quản trị shop thêm kênh ở trang Cài đặt shop.'}
        </p>
      )}
      <h2>Các phiên live</h2>
      {items.length === 0 ? (
        <p data-testid="livestreams-empty">Chưa có phiên live nào.</p>
      ) : (
        <div className="table-wrap">
          <table data-testid="livestreams">
            <thead>
              <tr>
                <th>Phiên live</th>
                <th>Trạng thái</th>
                <th>Kênh bán</th>
                <th>Giờ</th>
              </tr>
            </thead>
            <tbody>
              {items.map((l) => (
                <tr key={l.id}>
                  <td>
                    <Link href={livestreamHref(l.id)}>{l.title}</Link>
                  </td>
                  <td>
                    <span className="badge">{LIVESTREAM_STATUS_LABEL[l.status]}</span>
                  </td>
                  <td>{channelText(channelOf(l))}</td>
                  <td>{l.startedAt ? `Bắt đầu ${vnTime(l.startedAt)}` : l.scheduledAt ? `Dự kiến ${vnTime(l.scheduledAt)}` : `Tạo lúc ${vnTime(l.createdAt)}`}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}
      {items.length === 200 && <p className="muted">Đây là 200 phiên gần đây nhất.</p>}
    </KeepsTyped>
  );
}
