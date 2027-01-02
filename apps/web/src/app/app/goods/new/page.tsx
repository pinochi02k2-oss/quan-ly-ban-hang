import Link from 'next/link';
import { GOODS_PATH } from '../../../../lib/goods';
import { api, type Me } from '../../../../lib/session';
import { KeepsTyped } from '../../change-requests/use-write';
import { NewProductForm } from '../new-product-form';

export const dynamic = 'force-dynamic';

export default async function NewProductPage() {
  const me = await api<Me>('/api/v1/me');
  if (me.status !== 200 || !me.body.permissions.includes('catalog.manage')) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền thêm hàng. Chủ shop hoặc quản trị shop thêm được.</p>;
  return (
    <KeepsTyped>
      <p>
        <Link href={GOODS_PATH}>← Hàng hoá</Link>
      </p>
      <h1>Thêm hàng mới</h1>
      <NewProductForm />
    </KeepsTyped>
  );
}
