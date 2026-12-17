import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { fillPath } from '../../../lib/format';
import { api } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Opens a reconciliation request for a manual carrier row. The API decides who may and for which rows. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const b = (await req.json().catch(() => null)) as { resultId?: unknown; reason?: unknown; idempotencyKey?: unknown } | null;
  const reason = typeof b?.reason === 'string' ? b.reason.trim() : '';
  if (!b || typeof b.resultId !== 'string' || !UUID.test(b.resultId) || typeof b.idempotencyKey !== 'string' || !UUID.test(b.idempotencyKey) || reason.length < 1 || reason.length > 500) {
    return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  }
  const r = await api(fillPath('/api/v1/carrier-results/{id}/reconciliation-requests', { id: b.resultId }), { method: 'POST', body: { reason }, headers: { 'Idempotency-Key': b.idempotencyKey } });
  return NextResponse.json(r.body, { status: r.status });
}
