'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { codChangedText, codClosingErrorText, codText } from '../../../lib/cod-exceptions';
import { checkEvidence, toBase64 } from '../../../lib/evidence';

/**
 * Closes one exception, after somebody has settled the COD with the carrier. The COD that was seen goes along: when it has changed, the API refuses,
 * and the form shows the new one and keeps what was typed. The key changes with every answer, so a repeat after a lost one closes nothing twice.
 */
export function ClosingForm({ id, liveCod }: { id: string; liveCod: string | null }) {
  const router = useRouter();
  const [seen, setSeen] = useState(liveCod);
  const [reason, setReason] = useState('');
  const [file, setFile] = useState<File | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const inFlight = useRef(false);
  const key = useRef<string>(crypto.randomUUID());

  async function submit() {
    if (inFlight.current || !file) return;
    const check = checkEvidence(file);
    if (!check.ok) return setError(codClosingErrorText(check.code, 400));
    inFlight.current = true;
    setBusy(true);
    setError(null);
    try {
      const evidence = { contentType: file.type, base64: toBase64(await file.arrayBuffer()) };
      const res = await fetch('/bff/cod-closing', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ id, key: key.current, liveCod: seen, reason, evidence }) });
      const answer = (await res.json().catch(() => ({}))) as { code?: string; meta?: { liveCod?: string | null } };
      key.current = crypto.randomUUID();
      if (res.ok) return router.refresh();
      if (answer.code === 'COD_CHANGED') {
        const now = answer.meta?.liveCod ?? null;
        setSeen(now);
        setError(codChangedText(now));
      } else setError(codClosingErrorText(answer.code, res.status));
    } catch {
      setError(codClosingErrorText('NETWORK', 0));
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      data-testid="cod-closing-form"
      aria-label="Đóng việc về COD"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <p>
        COD của đơn mà bạn đang xác nhận: <strong data-testid="cod-seen">{codText(seen, 'không tính được')}</strong>
      </p>
      <label htmlFor={`reason-${id}`}>Đã xử lý với hãng thế nào (không ghi số điện thoại hay e-mail)</label>
      <input id={`reason-${id}`} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
      <label htmlFor={`file-${id}`}>Ảnh chụp cổng của hãng, hoặc giấy tờ của hãng (PNG, JPEG hoặc PDF, tối đa 2 MB)</label>
      <input id={`file-${id}`} type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
      <button type="submit" disabled={busy || reason.trim() === '' || file === null}>
        Đóng việc này
      </button>
      {error && (
        <p role="alert" className="error" data-testid="cod-closing-error">
          {error}
        </p>
      )}
    </form>
  );
}
