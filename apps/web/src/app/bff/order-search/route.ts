import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { isCursor } from '../../../lib/reconciliation-lists';
import { api } from '../../../lib/session';

/** Orders by the name or the phone number of their buyer. A POST, so that neither stands in an address, in the history of a browser or in a log on the way. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const { buyer, cursor } = ((await req.json().catch(() => null)) ?? {}) as { buyer?: unknown; cursor?: unknown };
  if (typeof buyer !== 'string' || !buyer.trim() || buyer.trim().length > 100) return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  const query = new URLSearchParams({ buyer: buyer.trim(), ...(isCursor(cursor) ? { cursor } : {}) });
  const r = await api(`/api/v1/order-worklist?${query.toString()}`);
  return NextResponse.json(r.body, { status: r.status });
}
