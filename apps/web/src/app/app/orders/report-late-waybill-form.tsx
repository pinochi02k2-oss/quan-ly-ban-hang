'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { LATE_REPORT_LIMITS, lateReportError, lateReportErrorText, lateReportSummary, type LateReportResult } from '../../../lib/late-report';

/** Reports a carrier waybill created for an order that was already sent (opens the order hold). Every rule is the API's. */
export function ReportLateWaybillForm({ orderId }: { orderId: string }) {
  const router = useRouter();
  const inFlight = useRef(false);
  const key = useRef<string>(crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [carrier, setCarrier] = useState('');
  const [waybill, setWaybill] = useState('');
  const [reason, setReason] = useState('');
  const [msg, setMsg] = useState<{ ok: boolean; text: string } | null>(null);

  async function submit() {
    if (inFlight.current || lateReportError({ carrierCode: carrier, waybill, reason })) return;
    inFlight.current = true;
    setBusy(true);
    setMsg(null);
    try {
      const res = await fetch('/bff/hold-reports', { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify({ orderId, carrierCode: carrier, waybill, reason, idempotencyKey: key.current }) });
      const body = (await res.json().catch(() => ({}))) as { code?: string } & Partial<LateReportResult>;
      if (!res.ok) {
        setMsg({ ok: false, text: lateReportErrorText(body.code, res.status) });
        return;
      }
      key.current = crypto.randomUUID();
      setMsg({ ok: true, text: lateReportSummary({ holdId: body.holdId ?? '', caseNo: body.caseNo ?? 0, event: body.event ?? '', inFlight: body.inFlight ?? [] }) });
      setWaybill('');
      setReason('');
      router.refresh();
    } catch {
      // The response may have been lost after the API committed: renew the key and reload what the page shows.
      key.current = crypto.randomUUID();
      setMsg({ ok: false, text: lateReportErrorText('NETWORK', 0) });
      router.refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  return (
    <form
      className="card"
      data-testid="report-late-form"
      aria-label="Báo vận đơn muộn"
      onSubmit={(e) => {
        e.preventDefault();
        void submit();
      }}
    >
      <h3>Báo vận đơn muộn</h3>
      <p className="muted">Dùng khi hãng đã tạo một vận đơn cho đơn này sau khi LSC đã gửi. Hệ thống không kiểm tra đơn đã gửi hay chưa: báo là mở hold, chặn gửi, gửi lại, nhập kết quả và nộp File B của đơn cho tới khi một người khác giải quyết. Người báo và người bổ sung thông tin vào hold không được tự giải quyết.</p>
      <label htmlFor="late-carrier">Hãng (ví dụ GHN)</label>
      <input id="late-carrier" value={carrier} maxLength={LATE_REPORT_LIMITS.carrier} onChange={(e) => setCarrier(e.target.value)} />
      <label htmlFor="late-waybill">Vận đơn của hãng</label>
      <input id="late-waybill" value={waybill} maxLength={LATE_REPORT_LIMITS.waybill} onChange={(e) => setWaybill(e.target.value)} />
      <label htmlFor="late-reason">Lý do</label>
      <input id="late-reason" value={reason} maxLength={LATE_REPORT_LIMITS.reason} onChange={(e) => setReason(e.target.value)} />
      <button type="submit" disabled={busy || lateReportError({ carrierCode: carrier, waybill, reason }) !== null}>
        Báo vận đơn muộn
      </button>
      {msg && (
        <p role={msg.ok ? 'status' : 'alert'} className={msg.ok ? 'muted' : 'error'} data-testid="report-late-message">
          {msg.text}
        </p>
      )}
    </form>
  );
}
