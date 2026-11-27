import { api, type Me } from '../../lib/session';

export const dynamic = 'force-dynamic';

export default async function Dashboard() {
  const me = await api<Me>('/api/v1/me');
  if (me.status !== 200) return null;
  return (
    <>
      <h1>Xin chào, {me.body.displayName}</h1>
      <p>
        Shop: <strong>{me.body.tenantName}</strong> · Xác thực 2 lớp: {me.body.totpEnabled ? 'đã bật' : 'chưa bật'}
      </p>
      <h2>Quyền của bạn</h2>
      <div data-testid="permissions">
        {me.body.permissions.map((p) => (
          <span key={p} className="badge">
            {p}
          </span>
        ))}
      </div>
      <p>
        Các chức năng bán hàng (livestream, đơn hàng, thanh toán, xuất Excel, duyệt lô, vận chuyển) sẽ có từ Giai đoạn 6 trở đi.
      </p>
    </>
  );
}
