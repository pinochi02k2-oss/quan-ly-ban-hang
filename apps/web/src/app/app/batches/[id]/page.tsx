import Link from 'next/link';
import { fillPath, formatVnd, label, VERSION_STATUS_LABEL, vnTime } from '../../../../lib/format';
import { api, type Me } from '../../../../lib/session';
import { ReviewTable, type ReviewItem } from './review-table';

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
  const outcomes = new Map(approval.body.items.map((i) => [i.exportItemId, i]));
  const items: ReviewItem[] = v.items.map((i) => ({ ...i, outcome: outcomes.get(i.id)?.outcome ?? null, outcomeReason: outcomes.get(i.id)?.reason ?? null }));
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
