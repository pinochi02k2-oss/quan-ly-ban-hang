import Link from 'next/link';
import { vnTime } from '../../../lib/format';
import { api, type Me } from '../../../lib/session';

interface Warning {
  waiting: number;
  versions: { batchId: string; versionId: string; versionNo: number; waiting: number; startedAt: string }[];
  versionCount: number;
  oldestStart: string;
  blockedUntil: string | null;
}

/**
 * Rows of a File B that wait because nobody may import the result file while the shop delegates the sending to LSC (ADR-016 MT-1, OD-8). The API
 * tells only an owner or a manager of the shop; for everybody else, and without such a warning, there is nothing here. `batchId`: on the page
 * of this batch, so only when its rows are among them.
 */
export async function ImportWarning({ me, batchId }: { me: Me; batchId?: string }) {
  if (!me.permissions.includes('shipments.read')) return null;
  const r = await api<{ warning: Warning | null }>('/api/v1/import-warning');
  const w = r.status === 200 ? r.body.warning : null;
  if (!w || (batchId !== undefined && !w.versions.some((v) => v.batchId === batchId))) return null;
  return (
    <section className="card" role="status" data-testid="import-warning">
      <h2>{w.blockedUntil ? 'Chưa nhập được kết quả của hãng' : 'Đã nhập được kết quả của hãng'}</h2>
      <p>
        <strong>{w.waiting}</strong> đơn đã nộp lên cổng của hãng đang chờ vận đơn, lâu nhất từ {vnTime(w.oldestStart)}.
      </p>
      {w.blockedUntil ? (
        <p>
          Shop đang cho LSC quyền gửi hàng, nên không ai nhập được tệp kết quả. Quyền đó hết hạn lúc <strong>{vnTime(w.blockedUntil)}</strong>. Muốn nhập sớm hơn, chủ shop cần thu hồi quyền gửi hàng đã cấp cho LSC. Các đơn này không bị huỷ và không được gửi lại.
        </p>
      ) : (
        <p>Quyền gửi hàng đã cấp cho LSC không còn hiệu lực. Hãy nhập tệp kết quả lấy từ cổng của hãng.</p>
      )}
      <ul>
        {w.versions.map((v) => (
          <li key={v.versionId}>
            {v.batchId === batchId ? 'Lô này' : <Link href={`/app/batches/${v.batchId}`}>Lô nộp lúc {vnTime(v.startedAt)}</Link>}, phiên bản v{v.versionNo}: {v.waiting} đơn
          </li>
        ))}
      </ul>
      {w.versionCount > w.versions.length && <p className="muted">Còn {w.versionCount - w.versions.length} phiên bản nữa.</p>}
    </section>
  );
}
