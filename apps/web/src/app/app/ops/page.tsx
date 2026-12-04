import { api } from '../../../lib/session';

interface SummaryBody {
  items: { tenantId: string; slug: string; name: string; activeMembers: number; auditEvents24h: number }[];
}
interface ShopsBody {
  items: { tenantId: string; name: string; operatorRole: string; scopes: string[]; validUntil: string | null }[];
}

export const dynamic = 'force-dynamic';

/** Central Operations console: only shops that authorized our company AND assigned this operator. */
export default async function OpsPage() {
  const [shops, summary] = await Promise.all([api<ShopsBody>('/api/v1/ops/shops'), api<SummaryBody>('/api/v1/ops/dashboard/summary')]);
  if (shops.status !== 200) return <p role="alert">Không tải được dữ liệu vận hành.</p>;
  const stats = new Map((summary.status === 200 ? summary.body.items : []).map((s) => [s.tenantId, s]));
  return (
    <>
      <h1>Trung tâm vận hành</h1>
      {shops.body.items.length === 0 && <p>Bạn chưa được phân công shop nào.</p>}
      <div className="table-wrap">
        <table data-testid="ops-shops">
          <thead>
            <tr>
              <th>Shop</th>
              <th>Vai trò vận hành</th>
              <th>Phạm vi được cấp</th>
              <th>Hiệu lực đến</th>
              <th>Thành viên</th>
              <th>Sự kiện 24h</th>
            </tr>
          </thead>
          <tbody>
            {shops.body.items.map((s) => (
              <tr key={s.tenantId}>
                <td>{s.name}</td>
                <td>{s.operatorRole}</td>
                <td>
                  {s.scopes.map((x) => (
                    <span key={x} className="badge">
                      {x}
                    </span>
                  ))}
                </td>
                <td>{s.validUntil ? new Date(s.validUntil).toLocaleDateString('vi-VN') : '—'}</td>
                <td>{stats.get(s.tenantId)?.activeMembers ?? '—'}</td>
                <td>{stats.get(s.tenantId)?.auditEvents24h ?? '—'}</td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
