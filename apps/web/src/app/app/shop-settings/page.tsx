import type { Channel } from '../../../lib/livestreams';
import { api } from '../../../lib/session';
import { KeepsTyped } from '../change-requests/use-write';
import { ChannelRow, NewChannelForm } from './channels';

export const dynamic = 'force-dynamic';

interface Account extends Omit<Channel, 'name'> {
  displayName: string;
  status: 'active' | 'disconnected';
}

/** What the shop needs before its first livestream: the channels in which it sells. */
export default async function ShopSettingsPage() {
  const res = await api<{ items: Account[] }>('/api/v1/social-accounts');
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền đổi cài đặt. Chủ shop hoặc quản trị shop đổi được.</p>;
  if (res.status !== 200) return <p role="alert">Không tải được cài đặt. Tải lại trang.</p>;
  const shown = (status: Account['status']): Channel[] => res.body.items.filter((a) => a.status === status).map(({ id, displayName, platform, isSimulated }) => ({ id, name: displayName, platform, isSimulated }));
  const [active, ended] = [shown('active'), shown('disconnected')];
  return (
    <KeepsTyped>
      <h1>Cài đặt shop</h1>
      <section className="card" data-testid="channels" aria-label="Kênh bán">
        <h2>Kênh bán</h2>
        {active.length === 0 ? (
          <p>Shop chưa có kênh nào. Phải có một kênh thì mới tạo được phiên live.</p>
        ) : (
          <ul>
            {active.map((c) => (
              <ChannelRow key={c.id} channel={c} />
            ))}
          </ul>
        )}
        {ended.length > 0 && <p className="muted">Đã ngừng dùng: {ended.map((c) => c.name).join(', ')}.</p>}
        <NewChannelForm />
      </section>
    </KeepsTyped>
  );
}
