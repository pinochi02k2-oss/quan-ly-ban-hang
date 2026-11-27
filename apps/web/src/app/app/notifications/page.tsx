import { vnTime } from '../../../lib/format';
import { api } from '../../../lib/session';
import { MarkAllRead, NotificationLink } from './notification-actions';

interface NotificationsBody {
  unreadCount: number;
  items: { id: string; kind: string; title: string; body: string; link: string | null; createdAt: string; readAt: string | null }[];
}

export const dynamic = 'force-dynamic';

/** The caller's own in-app notifications in this shop (AUTOMATION_WORKFLOWS §8). */
export default async function NotificationsPage() {
  const res = await api<NotificationsBody>('/api/v1/notifications?limit=50');
  if (res.status !== 200) return <p role="alert">Không tải được thông báo (mã {res.status}).</p>;
  return (
    <>
      <h1>Thông báo</h1>
      {res.body.unreadCount > 0 && <MarkAllRead />}
      {res.body.items.length === 0 ? (
        <p data-testid="notifications-empty">Chưa có thông báo.</p>
      ) : (
        <ul className="notifications" data-testid="notifications">
          {res.body.items.map((n) => (
            <li key={n.id} className={n.readAt ? 'read' : 'unread'} data-testid={`notification-${n.kind}`}>
              <div>
                <strong>{n.title}</strong> <span className="muted">· {vnTime(n.createdAt)}</span>
              </div>
              <div>{n.body}</div>
              {n.link && <NotificationLink id={n.id} href={n.link} unread={!n.readAt} />}
            </li>
          ))}
        </ul>
      )}
    </>
  );
}
