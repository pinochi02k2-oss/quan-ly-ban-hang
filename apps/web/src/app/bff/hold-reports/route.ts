import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { fillPath } from '../../../lib/format';
import { lateReportError } from '../../../lib/late-report';
import { api } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Reports a carrier waybill created for an order that was already submitted (opens the order hold). The API checks the permission and the order. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const b = (await req.json().catch(() => null)) as { orderId?: unknown; carrierCode?: unknown; waybill?: unknown; reason?: unknown; idempotencyKey?: unknown } | null;
  if (
    !b ||
    typeof b.orderId !== 'string' || !UUID.test(b.orderId) ||
    typeof b.idempotencyKey !== 'string' || !UUID.test(b.idempotencyKey) ||
    typeof b.carrierCode !== 'string' || typeof b.waybill !== 'string' || typeof b.reason !== 'string' ||
    lateReportError({ carrierCode: b.carrierCode, waybill: b.waybill, reason: b.reason }) !== null
  ) {
    return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  }
  const r = await api(fillPath('/api/v1/orders/{id}/hold-reports', { id: b.orderId }), {
    method: 'POST',
    body: { carrierCode: b.carrierCode.trim(), waybill: b.waybill.trim(), reason: b.reason.trim() },
    headers: { 'Idempotency-Key': b.idempotencyKey },
  });
  return NextResponse.json(r.body, { status: r.status });
}
