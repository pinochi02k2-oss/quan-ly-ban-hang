import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { fillPath } from '../../../lib/format';
import { api } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Forwards a dispatch (or a retry of failed items) with the session token and the browser's Idempotency-Key. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const b = (await req.json().catch(() => null)) as { versionId?: unknown; mode?: unknown; shippingAccountId?: unknown; idempotencyKey?: unknown } | null;
  if (!b || typeof b.versionId !== 'string' || !UUID.test(b.versionId) || typeof b.idempotencyKey !== 'string' || !UUID.test(b.idempotencyKey) || (b.mode !== 'initial' && b.mode !== 'retry')) {
    return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  }
  const headers = { 'Idempotency-Key': b.idempotencyKey };
  if (b.mode === 'retry') {
    const r = await api(fillPath('/api/v1/export-versions/{id}/dispatch/retry-failed', { id: b.versionId }), { method: 'POST', headers });
    return NextResponse.json(r.body, { status: r.status });
  }
  if (typeof b.shippingAccountId !== 'string' || !UUID.test(b.shippingAccountId)) return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  const r = await api(fillPath('/api/v1/export-versions/{id}/dispatch', { id: b.versionId }), { method: 'POST', body: { shippingAccountId: b.shippingAccountId }, headers });
  return NextResponse.json(r.body, { status: r.status });
}
