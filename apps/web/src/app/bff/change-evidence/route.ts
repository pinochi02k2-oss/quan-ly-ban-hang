import { NextResponse, type NextRequest } from 'next/server';
import { passFile } from '../../../lib/bff';
import { fillPath } from '../../../lib/format';
import { isUuid } from '../../../lib/holds';
import { apiRaw } from '../../../lib/session';

/** Downloads the file behind an outcome of a cancellation (`?request=<uuid>&outcome=<uuid>`). No Origin check, as in `hold-evidence`. */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('request');
  const outcomeId = req.nextUrl.searchParams.get('outcome');
  if (!isUuid(id) || !isUuid(outcomeId)) return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  return passFile(await apiRaw(fillPath('/api/v1/order-change-requests/{id}/outcomes/{outcomeId}/evidence', { id, outcomeId }), { accept: 'application/pdf, image/png, image/jpeg' }));
}
