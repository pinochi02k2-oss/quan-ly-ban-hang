'use client';

import { useRouter } from 'next/navigation';
import { useRef, useState } from 'react';
import { isTotpCode } from '../../../lib/evidence';
import { CARRIER_CODE, checkCsv, fileBErrorText, IMPORT_OUTCOME_LABEL, safeOrderRef } from '../../../lib/file-b';

export interface FileBAccount {
  id: string;
  carrierCode: string;
  label: string;
}
export interface ImportSummary {
  id: string;
  filename: string;
  carrierCode: string;
  rowCount: number;
  matchedCount: number;
  reviewCount: number;
  createdAt: string;
  review: { lineNo: number; orderRef: string; outcome: string; detail: string | null }[];
}

type Msg = { ok: boolean; text: string } | null;

/**
 * File B (ADR-016 R-13): start a manual submission of an approved version (step-up TOTP; the API refuses while the switch is off), and import
 * the carrier portal's result file. Every rule is the API's; its code is shown as text.
 */
export function FileBPanel({ versionId, accounts, canStart, canImport, imports }: { versionId: string; accounts: FileBAccount[]; canStart: boolean; canImport: boolean; imports: ImportSummary[] }) {
  const router = useRouter();
  const inFlight = useRef(false);
  const startKey = useRef<string>(crypto.randomUUID());
  const importKey = useRef<string>(crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [startMsg, setStartMsg] = useState<Msg>(null);
  const [importMsg, setImportMsg] = useState<Msg>(null);
  const [accountId, setAccountId] = useState(accounts[0]?.id ?? '');
  const [code, setCode] = useState('');
  const [carrier, setCarrier] = useState(accounts[0]?.carrierCode ?? '');
  const [file, setFile] = useState<File | null>(null);
  const [fileInputKey, setFileInputKey] = useState(0);

  async function post(url: string, payload: object): Promise<{ ok: boolean; status: number; body: { code?: string } }> {
    const res = await fetch(url, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(payload) });
    return { ok: res.ok, status: res.status, body: (await res.json().catch(() => ({}))) as { code?: string } };
  }

  async function guarded(setMsg: (m: Msg) => void, key: { current: string }, work: () => Promise<{ ok: boolean; text: string }>) {
    if (inFlight.current) return;
    inFlight.current = true;
    setBusy(true);
    setMsg(null);
    try {
      const out = await work();
      setMsg(out);
      if (out.ok) {
        key.current = crypto.randomUUID();
        router.refresh();
      }
    } catch {
      // The response may have been lost after the API committed: renew the key and reload what the page shows.
      key.current = crypto.randomUUID();
      setCode('');
      setMsg({ ok: false, text: fileBErrorText('NETWORK', 0) });
      router.refresh();
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }

  const start = () =>
    guarded(setStartMsg, startKey, async () => {
      const r = await post('/bff/file-b-start', { versionId, shippingAccountId: accountId, code, idempotencyKey: startKey.current });
      if (!r.ok) {
        setCode('');
        return { ok: false, text: fileBErrorText(r.body.code, r.status) };
      }
      setCode('');
      return { ok: true, text: 'Đã bắt đầu nộp File B. Sau khi nộp trên cổng hãng, nhập file kết quả bên dưới.' };
    });

  const doImport = () => {
    if (!file) return;
    return guarded(setImportMsg, importKey, async () => {
      const csv = await file.text();
      const check = checkCsv(csv);
      if (!check.ok) return { ok: false, text: fileBErrorText(check.code, 400) };
      const r = await post('/bff/carrier-results-import', { versionId, carrierCode: carrier, filename: file.name, csv, idempotencyKey: importKey.current });
      if (!r.ok) return { ok: false, text: fileBErrorText(r.body.code, r.status) };
      setFile(null);
      setFileInputKey((k) => k + 1);
      return { ok: true, text: 'Đã nhập file kết quả.' };
    });
  };

  return (
    <section data-testid="file-b-panel" aria-label="File B và file kết quả của hãng">
      <h2>Nộp File B và nhập kết quả</h2>

      {canStart && accounts.length > 0 && (
        <form
          className="card"
          aria-label="Bắt đầu nộp File B"
          onSubmit={(e) => {
            e.preventDefault();
            void start();
          }}
        >
          <h3>Bắt đầu nộp File B</h3>
          <p className="muted">Chỉ người giữ vai trò nộp File B, không phải người đã duyệt hay tạo phiên bản này, mới bắt đầu được. Cần mã xác thực 6 số.</p>
          <label htmlFor="fb-account">Tài khoản vận chuyển</label>
          <select
            id="fb-account"
            value={accountId}
            onChange={(e) => {
              setAccountId(e.target.value);
              setCarrier(accounts.find((a) => a.id === e.target.value)?.carrierCode ?? carrier);
            }}
          >
            {accounts.map((a) => (
              <option key={a.id} value={a.id}>
                {a.label}
              </option>
            ))}
          </select>
          <label htmlFor="fb-code">Mã xác thực 6 số</label>
          <input id="fb-code" inputMode="numeric" autoComplete="one-time-code" maxLength={6} value={code} onChange={(e) => setCode(e.target.value.replace(/\D/g, ''))} />
          <button type="submit" disabled={busy || !accountId || !isTotpCode(code)}>
            Bắt đầu nộp File B
          </button>
        </form>
      )}
      {canStart && accounts.length === 0 && <p className="muted">Chưa có tài khoản vận chuyển đang hoạt động để bắt đầu nộp File B.</p>}
      {startMsg && (
        <p role={startMsg.ok ? 'status' : 'alert'} className={startMsg.ok ? 'muted' : 'error'} data-testid="file-b-start-message">
          {startMsg.text}
        </p>
      )}

      {canImport && (
        <form
          className="card"
          aria-label="Nhập file kết quả của hãng"
          onSubmit={(e) => {
            e.preventDefault();
            void doImport();
          }}
        >
          <h3>Nhập file kết quả của hãng</h3>
          <label htmlFor="fb-carrier">Mã hãng (chữ hoa, ví dụ GHN)</label>
          <input id="fb-carrier" value={carrier} maxLength={20} onChange={(e) => setCarrier(e.target.value.toUpperCase())} />
          <label htmlFor="fb-file">File CSV (UTF-8, dòng đầu là tiêu đề: mã đơn hàng, mã vận đơn)</label>
          <input id="fb-file" key={fileInputKey} type="file" accept=".csv,text/csv" onChange={(e) => setFile(e.target.files?.[0] ?? null)} />
          <button type="submit" disabled={busy || !CARRIER_CODE.test(carrier) || file === null}>
            Nhập file kết quả
          </button>
          {importMsg && (
            <p role={importMsg.ok ? 'status' : 'alert'} className={importMsg.ok ? 'muted' : 'error'} data-testid="file-b-import-message">
              {importMsg.text}
            </p>
          )}
        </form>
      )}

      {imports.length > 0 && (
        <div data-testid="file-b-imports">
          <h3>Các file kết quả đã nhập</h3>
          <ul className="history">
            {imports.map((i) => (
              <li key={i.id}>
                <strong>{i.filename}</strong> · {i.carrierCode} · {i.matchedCount}/{i.rowCount} dòng khớp
                {i.reviewCount > 0 && <> · {i.reviewCount} dòng cần xem lại</>} · <span className="muted">{new Date(i.createdAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</span>
                {i.reviewCount > i.review.length && <div className="muted">Chỉ hiện {i.review.length} trong {i.reviewCount} dòng cần xem lại.</div>}
                {i.review.length > 0 && (
                  <ul>
                    {i.review.map((r) => (
                      <li key={r.lineNo} className="muted">
                        Dòng {r.lineNo} · {safeOrderRef(r.orderRef)} · {IMPORT_OUTCOME_LABEL[r.outcome] ?? r.outcome}
                        {r.detail ? ` (${r.detail})` : ''}
                      </li>
                    ))}
                  </ul>
                )}
              </li>
            ))}
          </ul>
        </div>
      )}
    </section>
  );
}
