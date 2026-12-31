import Link from 'next/link';
import { fillPath } from '../../../../lib/format';
import { isUuid } from '../../../../lib/holds';
import { who } from '../../../../lib/order-changes';
import type { ListedReview, ReviewDetail } from '../../../../lib/review-queue';
import { api, type Me } from '../../../../lib/session';
import { ReviewView } from './review-view';

export const dynamic = 'force-dynamic';

/** One comment that waits, or that was closed. The API says what is possible; the forms follow that. */
export default async function ReviewItemPage({ searchParams }: { searchParams: Promise<Record<string, string | string[] | undefined>> }) {
  const { id } = await searchParams;
  const missing = <p role="alert" data-testid="review-not-found">Không tìm thấy bình luận.</p>;
  if (typeof id !== 'string' || !isUuid(id)) return missing;
  const [review, waiting, me] = await Promise.all([
    api<ReviewDetail>(fillPath('/api/v1/review-queue/{id}', { id })),
    api<{ items: ListedReview[] }>('/api/v1/review-queue?status=OPEN&limit=2'),
    api<Me>('/api/v1/me'),
  ]);
  if (review.status === 403) return <p role="alert" data-testid="page-forbidden">Bạn không có quyền xử lý bình luận.</p>;
  if (review.status === 404) return missing;
  if (review.status !== 200 || me.status !== 200) return <p role="alert">Không tải được dữ liệu.</p>;
  const members = me.body.permissions.includes('members.read') ? await api<{ items: { userId: string; displayName: string }[] }>('/api/v1/members') : null;
  const names = new Map(members?.status === 200 ? members.body.items.map((m) => [m.userId, m.displayName]) : []);
  return (
    <>
      <p>
        <Link href="/app/review-queue">← Bình luận chờ xử lý</Link>
      </p>
      <ReviewView review={review.body} by={who(review.body.resolvedBy, me.body.userId, names)} nextId={(waiting.status === 200 && waiting.body.items.find((i) => i.id !== id)?.id) || null} />
    </>
  );
}
