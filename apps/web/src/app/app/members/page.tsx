import { DEDICATED_ROLE_LABEL, heldDedicated, isDedicatedRole } from '../../../lib/dedicated-roles';
import { api, type Me } from '../../../lib/session';
import { DedicatedRolePanel } from './dedicated-role-panel';

interface MembersBody {
  items: { id: string; email: string; displayName: string; status: string; roles: string[] }[];
}

export const dynamic = 'force-dynamic';

export default async function MembersPage() {
  const [res, me] = await Promise.all([api<MembersBody>('/api/v1/members'), api<Me>('/api/v1/me')]);
  const canManage = me.status === 200 && me.body.permissions.includes('members.manage');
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
              {canManage && <th>Vai trò chuyên biệt</th>}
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
                      {isDedicatedRole(r) ? DEDICATED_ROLE_LABEL[r] : r}
                    </span>
                  ))}
                </td>
                {canManage && (
                  <td>
                    <DedicatedRolePanel membershipId={m.id} name={m.displayName} held={heldDedicated(m.roles)} />
                  </td>
                )}
              </tr>
            ))}
          </tbody>
        </table>
      </div>
    </>
  );
}
