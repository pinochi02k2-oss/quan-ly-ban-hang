import Link from 'next/link';
import type { OrderOptions } from '../../../lib/order-changes';
import { NEXT_TEXT } from '../../../lib/order-edit';

/** How an order that lacks nothing gets to the carrier. */
export function HowItGoesOn({ next }: Pick<OrderOptions['versions'], 'next'>) {
  return (
    <>
      {NEXT_TEXT[next]} {next === 'ON_REQUEST' && <Link href="/app/review-queue">Tới chỗ tạo phiên bản mới →</Link>}
    </>
  );
}
