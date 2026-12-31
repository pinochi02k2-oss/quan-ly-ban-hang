import Link from 'next/link';
import { blockingRequest } from '../../../../lib/change-view';
import { changeErrorText, type Obstacle } from '../../../../lib/order-changes';

/** Why something is not possible now, with a link to the request that stands in the way. */
export function Why({ obstacle }: { obstacle: Obstacle }) {
  const request = blockingRequest(obstacle);
  return (
    <>
      {changeErrorText(obstacle.code, 409)} {request && <Link href={`/app/change-requests/${request}`}>Mở yêu cầu đó →</Link>}
    </>
  );
}
