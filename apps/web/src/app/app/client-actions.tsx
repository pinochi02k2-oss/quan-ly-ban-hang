'use client';

import { useRouter } from 'next/navigation';

async function post(path: string, body?: unknown) {
  await fetch(path, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body ?? {}) });
}

export function LogoutButton() {
  const router = useRouter();
  return (
    <button
      className="secondary"
      type="button"
      onClick={async () => {
        await post('/bff/logout');
        router.push('/login');
      }}
    >
      Đăng xuất
    </button>
  );
}

/** Operators choose which authorized shop to act in; the API re-checks the assignment on every request. */
export function ShopSwitcher({ shops, current }: { shops: { tenantId: string; name: string }[]; current: string }) {
  const router = useRouter();
  return (
    <>
      <label htmlFor="shop">Shop đang vận hành</label>
      <select
        id="shop"
        data-testid="shop-switcher"
        defaultValue={shops.some((s) => s.tenantId === current) ? current : ''}
        onChange={async (e) => {
          await post('/bff/shop', { tenantId: e.target.value || null });
          router.refresh();
        }}
      >
        <option value="">— Trung tâm vận hành —</option>
        {shops.map((s) => (
          <option key={s.tenantId} value={s.tenantId}>
            {s.name}
          </option>
        ))}
      </select>
    </>
  );
}
