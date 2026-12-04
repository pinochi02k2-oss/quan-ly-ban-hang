import Link from 'next/link';
import { redirect } from 'next/navigation';
import type { ReactNode } from 'react';
import { buildNavigation } from '../../lib/navigation';
import { api, type Me } from '../../lib/session';
import { LogoutButton, ShopSwitcher } from './client-actions';

interface ShopsBody {
  items: { tenantId: string; slug: string; name: string }[];
}

export const dynamic = 'force-dynamic';

export default async function AppLayout({ children }: { children: ReactNode }) {
  const me = await api<Me>('/api/v1/me');
  if (me.status === 401 || me.status === 404) redirect('/login');
  if (me.status !== 200) redirect('/login');
  const shops = await api<ShopsBody>('/api/v1/ops/shops');
  const operatorShops = shops.status === 200 ? shops.body.items : [];
  const nav = buildNavigation(me.body.permissions, { isOperator: operatorShops.length > 0 });
  const notes = await api<{ unreadCount: number }>('/api/v1/notifications?unread=true&limit=1');
  const unread = notes.status === 200 ? notes.body.unreadCount : 0;

  return (
    <div className="shell">
      <nav aria-label="Điều hướng chính" data-testid="main-nav">
        <div className="brand">LSC</div>
        {nav.map((item) => (
          <Link key={item.href} href={item.href}>
            {item.label}
            {item.href === '/app/notifications' && unread > 0 && (
              <span className="badge count" data-testid="unread-count" aria-label={`${unread} chưa đọc`}>
                {unread}
              </span>
            )}
          </Link>
        ))}
        <div className="who">
          <div data-testid="who-name">{me.body.displayName}</div>
          <div data-testid="who-tenant">{me.body.tenantName}</div>
          {operatorShops.length > 0 && <ShopSwitcher shops={operatorShops} current={me.body.tenantId} />}
          <LogoutButton />
        </div>
      </nav>
      <main>{children}</main>
    </div>
  );
}
