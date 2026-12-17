'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { checkEvidence, HOLD_DECISION_LABEL, HOLD_DECISIONS, holdResolutionErrorText, isTotpCode } from '../../../../lib/hold-resolution';

function toBase64(buf: ArrayBuffer): string {
  let s = '';
  const bytes = new Uint8Array(buf);
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
}

/** Resolves an OPEN hold: decision, reason, evidence file and the 6-digit code of the authenticator app. Every rule is the API's. */
export function HoldResolutionForm({ orderId }: { orderId: string }) {
  const router = useRouter();
  const [decision, setDecision] = useState(HOLD_DECISIONS[0]!);
  const [reason, setReason] = useState('');
  const [code, setCode] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<{ ok: boolean; text: string } | null>(null);
  const inFlight = useRef(false);
  const idempotencyKey = useRef<string>(crypto.randomUUID());

  const ready = reason.trim().length > 0 && isTotpCode(code) && file !== null;

  async function submit() {
    if (inFlight.current || !file) return;
    const check = checkEvidence(file);
    if (!check.ok) {
      setMessage({ ok: false, text: holdResolutionErrorText(check.code, 400) });
      return;
    }
    inFlight.current = true;
    setBusy(true);
    setMessage(null);
    try {
      const base64 = toBase64(await file.arrayBuffer());
      const res = await fetch('/bff/hold-resolution', {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ orderId, code, decision, reason, evidence: { contentType: file.type, base64 }, idempotencyKey: idempotencyKey.current }),
      });
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      if (!res.ok) {
        setMessage({ ok: false, text: holdResolutionErrorText(body.code, res.status) });
        setCode('');
        return;
      }
      idempotencyKey.current = crypto.randomUUID();
      setMessage({ ok: true, text: 'Đã giải quyết hold.' });
      setReason('');
      setCode('');
      setFile(null);
      router.refresh();
    } catch {
      // The response may have been lost after the API committed: a retry would carry a new challenge, so the key is renewed and the page refreshed.
      idempotencyKey.current = crypto.randomUUID();
      setMessage({ ok: false, text: holdResolutionErrorText('NETWORK', 0) });
      router.refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="card"
      data-testid="hold-resolution-form"
      aria-label="Giải quyết hold"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3>Giải quyết hold</h3>
      <p className="muted">Chỉ người giữ vai trò giải quyết hold, không phải người đã báo hold hay gửi vận đơn của đơn này, mới giải quyết được.</p>
      <label htmlFor="hold-decision">Quyết định</label>
      <select id="hold-decision" value={decision} onChange={(e) => setDecision(e.target.value)}>
        {HOLD_DECISIONS.map((d) => (
          <option key={d} value={d}>
            {HOLD_DECISION_LABEL[d]}
          </option>
        ))}
      </select>
      <label htmlFor="hold-reason">Lý do</label>
      <input id="hold-reason" value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      <label htmlFor="hold-evidence">Bằng chứng (PNG, JPEG hoặc PDF, tối đa 2 MB)</label>
      <input id="hold-evidence" type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      <label htmlFor="hold-code">Mã xác thực 6 số</label>
      <input id="hold-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
      <button type="submit" disabled={busy || !ready}>
        Giải quyết hold
      </button>
      {message && (
        <p role={message.ok ? 'status' : 'alert'} className={message.ok ? 'muted' : 'error'} data-testid="hold-resolution-message">
          {message.text}
        </p>
      )}
    </form>
  );
}
