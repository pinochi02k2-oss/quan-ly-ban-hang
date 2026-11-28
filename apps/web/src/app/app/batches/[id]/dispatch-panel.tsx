'use client';

import { useRouter } from 'next/navigation';
import { useState } from 'react';

const ERROR_TEXT: Record<string, string> = {
  VERSION_NOT_DISPATCHABLE: 'Phiên bản này không ở trạng thái có thể gửi.',
  VERSION_NOT_CURRENT: 'Phiên bản này không còn là phiên bản hiện hành.',
  APPROVAL_INVALIDATED: 'Quyết định duyệt đã bị vô hiệu; cần duyệt lại phiên bản mới.',
  NOT_APPROVED: 'Phiên bản chưa được duyệt.',
  SHIPPING_ACCOUNT_UNAVAILABLE: 'Tài khoản vận chuyển không khả dụng.',
  SIMULATED_DATA_TO_REAL_CARRIER: 'Dữ liệu mô phỏng không được gửi sang hãng thật.',
  NOTHING_TO_DISPATCH: 'Không có đơn lỗi nào có thể gửi lại.',
  FORBIDDEN: 'Bạn không có quyền gửi đơn sang hãng vận chuyển.',
};

/**
 * Starts the carrier submission of an approved version, or retries its failed items only. The browser
 * sends an Idempotency-Key per click; the API re-checks the approval for every item before any carrier call.
 */
export function DispatchPanel({ versionId, mode, accounts }: { versionId: string; mode: 'initial' | 'retry'; accounts: { id: string; label: string }[] }) {
  const router = useRouter();
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);

  async function go() {
    setBusy(true);
    setError(null);
    try {
      const res = await fetch('/bff/dispatch', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ versionId, mode, shippingAccountId: mode === 'initial' ? accountId : undefined, idempotencyKey: crypto.randomUUID() }),
      });
      if (!res.ok) {
        const p = (await res.json().catch(() => ({}))) as { code?: string };
        setError(ERROR_TEXT[p.code ?? ''] ?? `Không gửi được (${p.code ?? res.status}).`);
        return;
      }
      router.refresh();
    } finally {
      setBusy(false);
    }
  }

  if (mode === 'initial' && accounts.length === 0) return <p data-testid="dispatch-no-account">Chưa có tài khoản vận chuyển đang hoạt động.</p>;
  return (
    <section className="card actions" data-testid="dispatch-panel" aria-label="Gửi đơn sang hãng vận chuyển">
      {mode === 'initial' ? (
        <>
          <label htmlFor="shipping-account">Tài khoản vận chuyển</label>
          <select id="shipping-account" value={accountId} onChange={(e) => setAccountId(e.target.value)}>
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
          <button type="button" disabled={busy || !accountId} onClick={go}>
            Gửi đơn sang hãng vận chuyển
          </button>
        </>
      ) : (
        <button type="button" disabled={busy} onClick={go}>
          Gửi lại đơn lỗi
        </button>
      )}
      {error && (
        <p role="alert" className="error" data-testid="dispatch-error">
          {error}
        </p>
      )}
    </section>
  );
}
