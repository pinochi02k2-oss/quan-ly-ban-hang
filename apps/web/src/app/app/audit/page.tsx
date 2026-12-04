import { api } from '../../../lib/session';

interface AuditBody {
  items: { seq: number; occurredAt: string; action: string; entityType: string; actorUserId: string | null }[];
}
interface VerifyBody {
  ok: boolean;
  eventsChecked: number;
  firstBadSeq: number | null;
  reason: string | null;
}

export const dynamic = 'force-dynamic';

export default async function AuditPage() {
  const [list, verify] = await Promise.all([api<AuditBody>('/api/v1/audit-logs?limit=50'), api<VerifyBody>('/api/v1/audit-logs/verify')]);
  if (list.status === 403) return <p role="alert">Bạn không có quyền xem nhật ký kiểm toán.</p>;
  if (list.status !== 200 || verify.status !== 200) return <p role="alert">Không tải được dữ liệu.</p>;
  return (
    <>
      <h1>Nhật ký kiểm toán</h1>
      <p data-testid="audit-verify">
        Chuỗi băm: {verify.body.ok ? `toàn vẹn (${verify.body.eventsChecked} sự kiện)` : `BỊ PHÁ VỠ tại seq ${verify.body.firstBadSeq} (${verify.body.reason})`}
      </p>
      <div className="table-wrap">
        <table>
          <thead>
            <tr>
              <th>#</th>
              <th>Thời điểm</th>
              <th>Hành động</th>
              <th>Đối tượng</th>
            </tr>
          </thead>
          <tbody>
            {list.body.items.map((e) => (
              <tr key={e.seq}>
                <td>{e.seq}</td>
                <td>{new Date(e.occurredAt).toLocaleString('vi-VN', { timeZone: 'Asia/Ho_Chi_Minh' })}</td>
                <td>{e.action}</td>
                <td>{e.entityType}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
