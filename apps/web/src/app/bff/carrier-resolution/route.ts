import { NextResponse, type NextRequest } from 'next/server';
import { outcomeInputError } from '../../../lib/carrier-outcome';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { isEvidenceBody, isTotpCode } from '../../../lib/evidence';
import { fillPath } from '../../../lib/format';
import { api } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Resolves the outcome of a manual carrier row. The TOTP code belongs to the second request of the step-up, so this route asks the API for
 * the `carrier_outcome_resolve` challenge on the row and sends the resolution with it in the same call. The code is only forwarded.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const b = (await req.json().catch(() => null)) as {
    resultId?: unknown; requestId?: unknown; code?: unknown; outcome?: unknown; waybill?: unknown; codAccepted?: unknown; reason?: unknown; evidence?: unknown; idempotencyKey?: unknown;
  } | null;
  const reason = typeof b?.reason === 'string' ? b.reason.trim() : '';
  const waybill = typeof b?.waybill === 'string' ? b.waybill.trim() : '';
  const codAccepted = typeof b?.codAccepted === 'string' ? b.codAccepted : '';
  if (
    !b ||
    typeof b.resultId !== 'string' || !UUID.test(b.resultId) ||
    typeof b.requestId !== 'string' || !UUID.test(b.requestId) ||
    typeof b.idempotencyKey !== 'string' || !UUID.test(b.idempotencyKey) ||
    typeof b.code !== 'string' || !isTotpCode(b.code) ||
    typeof b.outcome !== 'string' || outcomeInputError({ outcome: b.outcome, waybill, codAccepted }) !== null ||
    reason.length < 1 || reason.length > 500 ||
    !isEvidenceBody(b.evidence)
  ) {
    return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  }
  const challenge = await api<{ challengeId?: string }>('/api/v1/step-up/challenges', { method: 'POST', body: { action: 'carrier_outcome_resolve', targetType: 'carrier_result', targetId: b.resultId } });
  if (challenge.status !== 201 || typeof challenge.body.challengeId !== 'string') return NextResponse.json(challenge.body, { status: challenge.status });
  const body = {
    requestId: b.requestId,
    challengeId: challenge.body.challengeId,
    code: b.code,
    outcome: b.outcome,
    ...(b.outcome === 'FOUND' ? { waybill, codAccepted } : {}),
    reason,
    evidence: { contentType: b.evidence.contentType, base64: b.evidence.base64 },
  };
  const r = await api(fillPath('/api/v1/carrier-results/{id}/resolution', { id: b.resultId }), { method: 'POST', body, headers: { 'Idempotency-Key': b.idempotencyKey } });
  return NextResponse.json(r.body, { status: r.status });
}
