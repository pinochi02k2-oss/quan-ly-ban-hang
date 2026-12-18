import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { fillPath } from '../../../lib/format';
import { EVIDENCE_TYPES, HOLD_DECISIONS, isTotpCode } from '../../../lib/hold-resolution';
import { api } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;

/**
 * Resolves the open hold of an order. The TOTP code belongs to the second request of the step-up, so this route asks the API for the
 * challenge (`shipment_hold_resolve` on the order; an unexpired one is reused) and sends the resolution with it in the same call. The code is
 * only forwarded, never kept or logged; the API decides everything else.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const b = (await req.json().catch(() => null)) as { orderId?: unknown; code?: unknown; decision?: unknown; reason?: unknown; evidence?: { contentType?: unknown; base64?: unknown }; idempotencyKey?: unknown } | null;
  const reason = typeof b?.reason === 'string' ? b.reason.trim() : '';
  const ev = b?.evidence;
  if (
    !b ||
    typeof b.orderId !== 'string' || !UUID.test(b.orderId) ||
    typeof b.idempotencyKey !== 'string' || !UUID.test(b.idempotencyKey) ||
    typeof b.code !== 'string' || !isTotpCode(b.code) ||
    typeof b.decision !== 'string' || !HOLD_DECISIONS.includes(b.decision) ||
    reason.length < 1 || reason.length > 500 ||
    !ev || typeof ev.contentType !== 'string' || !(EVIDENCE_TYPES as readonly string[]).includes(ev.contentType) ||
    typeof ev.base64 !== 'string' || ev.base64.length < 4 || ev.base64.length > 2_800_000 || ev.base64.length % 4 !== 0 || !BASE64.test(ev.base64)
  ) {
    return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  }
  const challenge = await api<{ challengeId?: string }>('/api/v1/step-up/challenges', { method: 'POST', body: { action: 'shipment_hold_resolve', targetType: 'order', targetId: b.orderId } });
  if (challenge.status !== 201 || typeof challenge.body.challengeId !== 'string') return NextResponse.json(challenge.body, { status: challenge.status });
  const r = await api(fillPath('/api/v1/orders/{id}/hold-resolution', { id: b.orderId }), {
    method: 'POST',
    body: { challengeId: challenge.body.challengeId, code: b.code, decision: b.decision, reason, evidence: { contentType: ev.contentType, base64: ev.base64 } },
    headers: { 'Idempotency-Key': b.idempotencyKey },
  });
  return NextResponse.json(r.body, { status: r.status });
}
