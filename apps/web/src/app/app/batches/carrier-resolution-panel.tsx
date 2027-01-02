'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { CARRIER_OUTCOME_LABEL, CARRIER_OUTCOMES, carrierOutcomeErrorText, outcomeInputError } from '../../../lib/carrier-outcome';
import { carrierCodeText } from '../../../lib/carrier-words';
import { checkEvidence, isTotpCode, toBase64 } from '../../../lib/evidence';

export interface ManualResult {
  id: string;
  clientOrderCode: string;
  carrierCode: string;
  statusLabel: string;
  openRequest: { id: string; reason: string } | null;
  awaitingIndependentResolver: boolean;
}

type Msg = { ok: boolean; text: string } | null;

/** One manual carrier row: open a reconciliation request, or resolve the open one. Every rule is the API's; its code is shown as text. */
export function CarrierResolutionPanel({ row, canRequest, canResolve }: { row: ManualResult; canRequest: boolean; canResolve: boolean }) {
  const router = useRouter();
  const inFlight = useRef(false);
  const key = useRef<string>(crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [msg, setMsg] = useState<Msg>(null);
  const [reason, setReason] = useState('');
  const [outcome, setOutcome] = useState(CARRIER_OUTCOMES[0]!);
  const [waybill, setWaybill] = useState('');
  const [cod, setCod] = useState('');
  const [code, setCode] = useState('');
  const [file, setFile] = useState<File | null>(null);

  async function run(work: () => Promise<Response | null>, okText: string, afterFail?: () => void) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMsg(null);
    try {
      const res = await work();
      if (!res) return;
      const body = (await res.json().catch(() => ({}))) as { code?: string };
      if (!res.ok) {
        setMsg({ ok: false, text: carrierOutcomeErrorText(body.code, res.status) });
        afterFail?.();
        return;
      }
      key.current = crypto.randomUUID();
      setMsg({ ok: true, text: okText });
      setReason('');
      setCode('');
      setFile(null);
      router.refresh();
    } catch {
      // The response may have been lost after the API committed: renew the key and reload what the page shows.
      key.current = crypto.randomUUID();
      setMsg({ ok: false, text: carrierOutcomeErrorText('NETWORK', 0) });
      router.refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const post = (url: string, payload: object) => fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });

  const openRequest = () => run(() => post('/bff/reconciliation-requests', { resultId: row.id, reason, idempotencyKey: key.current }), 'Đã mở yêu cầu đối soát.');

  async function resolve() {
    const bad = outcomeInputError({ outcome, waybill, codAccepted: cod });
    if (bad) return setMsg({ ok: false, text: carrierOutcomeErrorText(bad, 400) });
    if (!file) return;
    const check = checkEvidence(file);
    if (!check.ok) return setMsg({ ok: false, text: carrierOutcomeErrorText(check.code, 400) });
    await run(
      async () => post('/bff/carrier-resolution', { resultId: row.id, requestId: row.openRequest!.id, code, outcome, waybill, codAccepted: cod, reason, evidence: { contentType: file.type, base64: toBase64(await file.arrayBuffer()) }, idempotencyKey: key.current }),
      'Đã ghi kết quả đối soát.',
      () => setCode(''),
    );
  }

  return (
    <li className="card" data-testid={`manual-${row.clientOrderCode}`}>
      <p>
        <strong>{row.clientOrderCode}</strong> · {row.carrierCode} · <span className="badge">{row.statusLabel}</span>
      </p>
      {row.openRequest ? <p className="muted">Yêu cầu đối soát đang mở: {carrierCodeText(row.openRequest.reason)}</p> : <p className="muted">Chưa có yêu cầu đối soát.</p>}
      {row.awaitingIndependentResolver && (
        <p role="status" data-testid="awaiting-resolver">
          Chưa có người độc lập đủ điều kiện giải quyết; ca này chờ người có vai trò và không bị loại bởi tách biệt nhiệm vụ.
        </p>
      )}

      {!row.openRequest && canRequest && (
        <form
          onSubmit={(e) => {
            e.preventDefault();
            void openRequest();
          }}
        >
          <label htmlFor={`req-${row.id}`}>Lý do mở yêu cầu đối soát</label>
          <input id={`req-${row.id}`} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          <button type="submit" disabled={busy || reason.trim().length === 0}>
            Mở yêu cầu đối soát
          </button>
        </form>
      )}

      {row.openRequest && canResolve && (
        <form
          aria-label={`Giải quyết kết quả của ${row.clientOrderCode}`}
          onSubmit={(e) => {
            e.preventDefault();
            void resolve();
          }}
        >
          <label htmlFor={`out-${row.id}`}>Kết quả</label>
          <select id={`out-${row.id}`} value={outcome} onChange={(e) => {
              setOutcome(e.target.value);
              setWaybill('');
              setCod('');
            }}>
            {CARRIER_OUTCOMES.map((o) => (
              <option key={o} value={o}>
                {CARRIER_OUTCOME_LABEL[o]}
              </option>
            ))}
          </select>
          {outcome === 'FOUND' && (
            <>
              <label htmlFor={`wb-${row.id}`}>Vận đơn của hãng</label>
              <input id={`wb-${row.id}`} value={waybill} maxLength={60} onChange={(e) => setWaybill(e.target.value)} />
              <label htmlFor={`cod-${row.id}`}>COD hãng nhận (đồng, số nguyên)</label>
              <input id={`cod-${row.id}`} inputMode="numeric" value={cod} onChange={(e) => setCod(e.target.value.replace(/\D/g, ''))} />
            </>
          )}
          <label htmlFor={`why-${row.id}`}>Lý do</label>
          <input id={`why-${row.id}`} value={reason} maxLength={500} onChange={(e) => setReason(e.target.value)} />
          <label htmlFor={`ev-${row.id}`}>Bằng chứng (PNG, JPEG hoặc PDF, tối đa 2 MB)</label>
          <input id={`ev-${row.id}`} type="file" accept="image/png,image/jpeg,application/pdf" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <label htmlFor={`code-${row.id}`}>Mã xác thực 6 số</label>
          <input id={`code-${row.id}`} inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          <button type="submit" disabled={busy || reason.trim().length === 0 || !isTotpCode(code) || file === null}>
            Ghi kết quả đối soát
          </button>
        </form>
      )}
      {row.openRequest && !canResolve && <p className="muted">Chỉ người giữ vai trò giải quyết kết quả của hãng, không phải người đã yêu cầu hay gửi đơn, mới ghi được kết quả.</p>}
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} className={msg.ok ? 'muted' : 'error'} data-testid="manual-message">
          {msg.text}
        </p>
      )}
    </li>
  );
}
