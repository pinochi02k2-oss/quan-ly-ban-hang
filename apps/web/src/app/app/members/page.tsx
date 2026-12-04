import { api } from '../../../lib/session';

interface MembersBody {
  items: { id: string; email: string; displayName: string; status: string; roles: string[] }[];
}

export const dynamic = 'force-dynamic';

export default async function MembersPage() {
  const res = await api<MembersBody>('/api/v1/members');
  if (res.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xem danh sách thành viên.</p>;
  if (res.status !== 200) return <p role="alert">Không tải được dữ liệu (mã {res.status}).</p>;
  return (
    <>
      <h1>Thành viên & vai trò</h1>
      <div className="table-wrap">
        <table data-testid="members-table">
          <thead>
            <tr>
              <th>Tên</th>
              <th>Email</th>
              <th>Trạng thái</th>
              <th>Vai trò</th>
            </tr>
          </thead>
          <tbody>
            {res.body.items.map((m) => (
              <tr key={m.id}>
                <td>{m.displayName}</td>
                <td>{m.email}</td>
                <td>{m.status}</td>
                <td>
                  {m.roles.map((r) => (
                    <span key={r} className="badge">
                      {r}
                    </span>
                  ))}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
