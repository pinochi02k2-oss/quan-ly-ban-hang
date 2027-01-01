'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { DEDICATED_ROLE_CODES, DEDICATED_ROLE_HINT, DEDICATED_ROLE_LABEL, dedicatedErrorText } from '../../../lib/dedicated-roles';

/** Grants or takes back one dedicated role of a member. Every rule is the API's; a refusal is shown as the API gave it. */
export function DedicatedRolePanel({ membershipId, name, held }: { membershipId: string; name: string; held: string[] }) {
  const router = useRouter();
  const [role, setRole] = useState(DEDICATED_ROLE_CODES[0]!);
  const [reason, setReason] = useState('');
  const [busy, setBusy] = useState(false);
  const inFlight = useRef(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);

  async function send(action: 'grant' | 'revoke') {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const res = await fetch('/bff/dedicated-roles', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ membershipId, role, action, reason }) });
      const body = (await res.json().catch(() => ({}))) as { code?: string; changed?: boolean };
      if (!res.ok) {
        setMessage({ ok: false, text: dedicatedErrorText(body.code, res.status) });
        return;
      }
      setMessage({ ok: true, text: body.changed === false ? 'Không có gì thay đổi.' : action === 'grant' ? 'Đã cấp vai trò.' : 'Đã thu hồi vai trò.' });
      setReason('');
      router.refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <details data-testid={`dedicated-panel-${membershipId}`}>
      <summary>Vai trò chuyên biệt</summary>
      <div className="actions">
        <label htmlFor={`role-${membershipId}`}>Vai trò</label>
        <select id={`role-${membershipId}`} value={role} onChange={(e) => setRole(e.target.value)} aria-label={`Vai trò chuyên biệt của ${name}`} aria-describedby={`hint-${membershipId}`}>
          {DEDICATED_ROLE_CODES.map((c) => (
            <option key={c} value={c}>
              {DEDICATED_ROLE_LABEL[c]}
              {held.includes(c) ? ' (đang giữ)' : ''}
            </option>
          ))}
        </select>
        <p id={`hint-${membershipId}`} className="muted" data-testid="dedicated-hint">
          {DEDICATED_ROLE_HINT[role]}
        </p>
        <label htmlFor={`reason-${membershipId}`}>Lý do (ít nhất 3 ký tự)</label>
        <input id={`reason-${membershipId}`} aria-label={`Lý do đổi vai trò của ${name}`} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
        <button type="button" disabled={busy || reason.trim().length < 3} aria-label={`Cấp vai trò cho ${name}`} onClick={() => send('grant')}>
          Cấp
        </button>
        <button type="button" className="secondary" disabled={busy || reason.trim().length < 3} aria-label={`Thu hồi vai trò của ${name}`} onClick={() => send('revoke')}>
          Thu hồi
        </button>
        {message && (
          <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'muted' : 'error'} data-testid="dedicated-message">
            {message.text}
          </p>
        )}
      </div>
    </details>
  );
}
