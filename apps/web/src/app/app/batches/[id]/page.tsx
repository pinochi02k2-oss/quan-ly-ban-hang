import Link from 'next/link';
import { fillPath, formatVnd, label, VERSION_STATUS_LABEL, vnTime } from '../../../../lib/format';
import { api, type Me } from '../../../../lib/session';
import { DispatchPanel } from './dispatch-panel';
import { isManualResult } from '../../../../lib/carrier-outcome';
import { mayImportResults } from '../../../../lib/file-b';
import { CarrierResolutionPanel, type ManualResult } from '../carrier-resolution-panel';
import { ImportWarning } from '../import-warning';
import { FileBPanel, type ImportSummary } from '../file-b-panel';
import { ReviewTable, type ReviewItem } from './review-table';

const MANUAL_STATUS_LABEL: Readonly<Record<string, string>> = { MANUAL_RECONCILIATION: 'Cần đối soát thủ công', MANUAL_SUBMITTING: 'Đang nộp thủ công (File B)' };

interface SubmissionsBody {
  results: { id: string; exportItemId: string; clientOrderCode: string; carrierCode: string; status: string; waybill: string | null; lastErrorCode: string | null }[];
  dispatches: { kind: string; itemCount: number; succeededCount: number | null; completedAt: string | null; createdAt: string }[];
}
interface ResolutionStatusBody {
  openRequest: { id: string; reason: string } | null;
  awaitingIndependentResolver: boolean;
}
interface ImportsBody {
  items: { id: string; filename: string; carrierCode: string; rowCount: number; matchedCount: number; reviewCount: number; createdAt: string; rows: { lineNo: number; orderRef: string; outcome: string; detail: string | null }[] }[];
}
interface AccountsBody {
  items: { id: string; carrierCode: string; displayName: string; isSimulated: boolean; status: string }[];
}

interface BatchBody {
  id: string;
  livestreamId: string;
  currentVersionId: string | null;
  versions: { id: string; versionNo: number; status: string; generatedAt: string }[];
}
interface VersionBody {
  id: string;
  versionNo: number;
  status: string;
  contentHash: string;
  calcVersion: string;
  isSimulated: boolean;
  generatedAt: string;
  totals: { orderCount: number; merchandiseTotal: string; netVerifiedPaid: string; outstandingMerchandise: string; finalCod: string };
  items: Omit<ReviewItem, 'outcome' | 'outcomeReason'>[];
  events: { fromStatus: string | null; toStatus: string; reason: string; createdAt: string }[];
}
interface FilesBody {
  items: { id: string; kind: 'SHOP_SUMMARY' | 'CARRIER_IMPORT'; carrierCode: string | null; sha256: string; byteSize: number; rowCount: number; excludedCount: number }[];
}
interface ApprovalBody {
  request: { status: string; closeReason: string | null; createdAt: string } | null;
  decision: {
    decision: string;
    resultingStatus: string;
    approvedBy: string;
    approvedAt: string;
    sodWaived: boolean;
    effectiveState: 'EFFECTIVE' | 'INVALIDATED';
    invalidationCause: string | null;
    invalidatedAt: string | null;
    reason: string | null;
  } | null;
  items: { exportItemId: string; outcome: 'APPROVED' | 'REJECTED'; reason: string | null }[];
}

export const dynamic = 'force-dynamic';

const DECISION_LABEL: Record<string, string> = { APPROVE_ALL: 'Duyệt tất cả đơn hợp lệ', APPROVE_SELECTED: 'Duyệt các đơn đã chọn', REJECT_VERSION: 'Từ chối cả phiên bản' };

/**
 * One batch: the current version's frozen snapshot (read-only, ORDER_APPROVAL §3.2 step 4), its files,
 * the approval decision and the history. Totals and eligibility come from the API; nothing is computed here.
 */
export default async function BatchPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!/^[0-9a-f-]{36}$/i.test(id)) return <p role="alert">Không tìm thấy lô.</p>;
  const [batch, me] = await Promise.all([api<BatchBody>(fillPath('/api/v1/export-batches/{id}', { id })), api<Me>('/api/v1/me')]);
  if (batch.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem lô xuất đơn.</p>;
  if (batch.status !== 200) return <p role="alert">Không tìm thấy lô.</p>;
  const versionId = batch.body.currentVersionId;
  if (!versionId) return <p>Lô chưa có phiên bản.</p>;
  const [version, files, approval] = await Promise.all([
    api<VersionBody>(fillPath('/api/v1/export-versions/{id}', { id: versionId })),
    api<FilesBody>(fillPath('/api/v1/export-versions/{id}/files', { id: versionId })),
    api<ApprovalBody>(fillPath('/api/v1/export-versions/{id}/approval', { id: versionId })),
  ]);
  if (version.status !== 200 || files.status !== 200 || approval.status !== 200) return <p role="alert">Không tải được dữ liệu.</p>;
  const v = version.body;
  const perms = me.status === 200 ? me.body.permissions : [];
  const [subs, accounts] = perms.includes('shipments.read')
    ? await Promise.all([api<SubmissionsBody>(fillPath('/api/v1/export-versions/{id}/submissions', { id: versionId })), api<AccountsBody>('/api/v1/shipping-accounts')])
    : [null, null];
  const shipped = new Map((subs?.status === 200 ? subs.body.results : []).map((r) => [r.exportItemId, { status: r.status, waybill: r.waybill, errorCode: r.lastErrorCode }]));
  const outcomes = new Map(approval.body.items.map((i) => [i.exportItemId, i]));
  const items: ReviewItem[] = v.items.map((i) => ({ ...i, outcome: outcomes.get(i.id)?.outcome ?? null, outcomeReason: outcomes.get(i.id)?.reason ?? null, shipping: shipped.get(i.id) ?? null }));
  const operatorShops = perms.includes('shipments.dispatch') ? await api<{ items: { tenantId: string }[] }>('/api/v1/ops/shops') : null;
  const canImport = me.status === 200 && operatorShops?.status === 200 && mayImportResults(perms, me.body.tenantId, operatorShops.body.items);
  const canDispatch = perms.includes('shipments.dispatch') && approval.body.decision?.effectiveState === 'EFFECTIVE';
  const imports = subs ? await api<ImportsBody>(fillPath('/api/v1/export-versions/{id}/carrier-results/imports', { id: versionId })) : null;
  const importSummaries: ImportSummary[] = (imports?.status === 200 ? imports.body.items : []).map((i) => ({ id: i.id, filename: i.filename, carrierCode: i.carrierCode, rowCount: i.rowCount, matchedCount: i.matchedCount, reviewCount: i.reviewCount, createdAt: i.createdAt, review: i.rows.filter((r) => r.outcome !== 'MATCHED').slice(0, 50).map((r) => ({ lineNo: r.lineNo, orderRef: r.orderRef, outcome: r.outcome, detail: r.detail })) }));
  const fileBAccounts = (accounts?.status === 200 ? accounts.body.items : []).filter((a) => a.status === 'active' && (!v.isSimulated || a.isSimulated)).map((a) => ({ id: a.id, carrierCode: a.carrierCode, label: `${a.carrierCode} — ${a.displayName}${a.isSimulated ? ' (mô phỏng)' : ''}` }));
  const fileBStatuses = ['APPROVED', 'PARTIALLY_APPROVED', 'PARTIALLY_SUBMITTED', 'SUBMITTING'];
  const activeAccounts = (accounts?.status === 200 ? accounts.body.items : [])
    .filter((a) => a.status === 'active' && (!v.isSimulated || a.isSimulated))
    .map((a) => ({ id: a.id, label: `${a.carrierCode} — ${a.displayName}${a.isSimulated ? ' (mô phỏng)' : ''}` }));
  // Manual rows (11.B): shown with their reconciliation request. At most 20 are read, one status call each; the API checks every permission.
  const manualRows: ManualResult[] = [];
  let manualUnread = 0;
  if (subs?.status === 200 && perms.includes('shipments.dispatch')) {
    const allManual = subs.body.results.filter((r) => isManualResult(r.status));
    const manual = allManual.slice(0, 20);
    manualUnread = allManual.length - manual.length;
    const statuses = await Promise.all(manual.map((r) => api<ResolutionStatusBody>(fillPath('/api/v1/carrier-results/{id}/resolution-status', { id: r.id }))));
    manual.forEach((r, n) => {
      const st = statuses[n]!;
      if (st.status !== 200) manualUnread += 1;
      else manualRows.push({ id: r.id, clientOrderCode: r.clientOrderCode, carrierCode: r.carrierCode, statusLabel: MANUAL_STATUS_LABEL[r.status] ?? r.status, openRequest: st.body.openRequest, awaitingIndependentResolver: st.body.awaitingIndependentResolver });
    });
  }
  const canDecide = me.status === 200 && me.body.permissions.includes('batches.approve') && v.status === 'PENDING_APPROVAL' && approval.body.request?.status === 'OPEN';
  const d = approval.body.decision;

  return (
    <>
      <p>
        <Link href="/app/batches">← Danh sách lô</Link>
      </p>
      <h1>
        Lô xuất đơn — phiên bản v{v.versionNo}{' '}
        <span className={`badge status-${v.status.toLowerCase()}`} data-testid="version-status">
          {label(VERSION_STATUS_LABEL, v.status)}
        </span>
      </h1>
      {v.isSimulated && (
        <p role="alert" className="error" data-testid="simulated-banner">
          DỮ LIỆU MÔ PHỎNG — SIMULATED — NOT REAL
        </p>
      )}
      <p className="muted">
        Tạo lúc {vnTime(v.generatedAt)} · tính tiền {v.calcVersion} · mã băm <code data-testid="content-hash">{v.contentHash.slice(0, 12)}</code>
      </p>

      {me.status === 200 && <ImportWarning me={me.body} batchId={id} />}

      <section className="totals" data-testid="totals" aria-label="Tổng hợp">
        <div>
          <span>Số đơn</span>
          <strong>{v.totals.orderCount}</strong>
        </div>
        <div>
          <span>Σ tiền hàng</span>
          <strong>{formatVnd(v.totals.merchandiseTotal)}</strong>
        </div>
        <div>
          <span>Σ đã thanh toán (xác minh)</span>
          <strong>{formatVnd(v.totals.netVerifiedPaid)}</strong>
        </div>
        <div>
          <span>Σ COD</span>
          <strong data-testid="total-cod">{formatVnd(v.totals.finalCod)}</strong>
        </div>
      </section>

      <h2>File</h2>
      {files.body.items.length === 0 ? (
        <p>Chưa có file (đang tạo).</p>
      ) : (
        <ul data-testid="files">
          {files.body.items.map((f) => (
            <li key={f.id}>
              <a href={`/bff/export-files/${f.id}`} data-testid={`file-${f.kind}`}>
                {f.kind === 'SHOP_SUMMARY' ? 'File A — Tổng hợp đơn cho shop' : `File B — Nhập đơn vận chuyển (${f.carrierCode ?? ''})`}
              </a>{' '}
              · {f.rowCount} dòng{f.excludedCount > 0 ? ` · ${f.excludedCount} đơn bị loại` : ''} · SHA-256 <code data-testid={`sha-${f.kind}`}>{f.sha256}</code>
            </li>
          ))}
        </ul>
      )}

      {d && (
        <section className={`card decision ${d.effectiveState === 'INVALIDATED' ? 'invalidated' : ''}`} data-testid="decision">
          <h2>Quyết định</h2>
          <p>
            <strong data-testid="decision-result">{label(VERSION_STATUS_LABEL, d.resultingStatus)}</strong> — {DECISION_LABEL[d.decision] ?? d.decision} · {vnTime(d.approvedAt)}
            {d.sodWaived && <span className="badge">Miễn tách biệt nhiệm vụ (SoD-2)</span>}
          </p>
          {d.reason && <p>Lý do: {d.reason}</p>}
          {d.effectiveState === 'INVALIDATED' && (
            <p role="alert" className="error" data-testid="decision-invalidated">
              Quyết định đã bị vô hiệu ({d.invalidationCause}). Phiên bản mới cần được duyệt lại.
            </p>
          )}
        </section>
      )}
      {!d && approval.body.request?.status === 'OPEN' && !canDecide && <p data-testid="awaiting">Đang chờ người có quyền duyệt.</p>}

      {canDispatch && (v.status === 'APPROVED' || v.status === 'PARTIALLY_APPROVED') && <DispatchPanel versionId={v.id} mode="initial" accounts={activeAccounts} />}
      {canDispatch && v.status === 'PARTIALLY_SUBMITTED' && <DispatchPanel versionId={v.id} mode="retry" accounts={[]} />}
      {v.status === 'SUBMITTING' && <p data-testid="submitting">Đang gửi đơn sang hãng vận chuyển… (tải lại trang để cập nhật)</p>}

      {subs && fileBStatuses.includes(v.status) && (perms.includes('batches.submit_file_b') || canImport || importSummaries.length > 0) && (
        <FileBPanel key={v.id} versionId={v.id} accounts={fileBAccounts} canStart={perms.includes('batches.submit_file_b') && ['APPROVED', 'PARTIALLY_APPROVED'].includes(v.status)} canImport={canImport} imports={importSummaries} />
      )}
      {manualUnread > 0 && (
        <p role="alert" className="error" data-testid="manual-unread">
          {manualUnread} dòng cần đối soát thủ công chưa hiển thị được (quá 20 dòng hoặc không tải được trạng thái). Tải lại trang để thử lại, hoặc xem{' '}
          <Link href="/app/carrier-reconciliation">danh sách chờ đối soát</Link>.
        </p>
      )}
      {manualRows.length > 0 && (
        <section data-testid="manual-rows" aria-label="Dòng cần đối soát thủ công">
          <h2>Cần đối soát thủ công ({manualRows.length})</h2>
          <p>
            <Link href="/app/carrier-reconciliation" data-testid="all-awaiting-link">
              Tất cả dòng chờ đối soát của shop →
            </Link>
          </p>
          <ul className="notifications">
            {manualRows.map((r) => (
              <CarrierResolutionPanel key={r.id} row={r} canRequest={true} canResolve={perms.includes('carrier.reconciliation.resolve')} />
            ))}
          </ul>
        </section>
      )}

      <h2>Đơn hàng</h2>
      <ReviewTable versionId={v.id} contentHash={v.contentHash} items={items} canDecide={canDecide} />

      <h2>Lịch sử</h2>
      <ol className="history" data-testid="history">
        {batch.body.versions
          .slice()
          .reverse()
          .map((x) => (
            <li key={x.id}>
              v{x.versionNo}: {label(VERSION_STATUS_LABEL, x.status)} · {vnTime(x.generatedAt)}
            </li>
          ))}
        {v.events.map((e, n) => (
          <li key={`e${n}`}>
            v{v.versionNo} {e.fromStatus ? `${label(VERSION_STATUS_LABEL, e.fromStatus)} → ` : ''}
            {label(VERSION_STATUS_LABEL, e.toStatus)} · {e.reason} · {vnTime(e.createdAt)}
          </li>
        ))}
      </ol>
    </>
  );
}
