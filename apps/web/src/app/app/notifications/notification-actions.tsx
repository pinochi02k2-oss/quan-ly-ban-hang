'use client';

import { useRouter } from 'next/navigation';

async function markRead(body: { id: string } | { all: true }) {
  await fetch('/bff/notifications/read', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
}

/** Opens the linked page and marks the notification read on the way. */
export function NotificationLink({ id, href, unread }: { id: string; href: string; unread: boolean }) {
  const router = useRouter();
  return (
    <a
      href={href}
      onClick={async (e) => {
        e.preventDefault();
        if (unread) await markRead({ id });
        router.push(href);
        router.refresh();
      }}
    >
      Mở
    </a>
  );
}

export function MarkAllRead() {
  const router = useRouter();
  return (
    <button
      type="button"
      className="secondary"
      onClick={async () => {
        await markRead({ all: true });
        router.refresh();
      }}
    >
      Đánh dấu tất cả đã đọc
    </button>
  );
}
