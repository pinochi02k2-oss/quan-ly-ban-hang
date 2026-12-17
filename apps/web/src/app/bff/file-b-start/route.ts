import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { isTotpCode } from '../../../lib/evidence';
import { fillPath } from '../../../lib/format';
import { api } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Starts a manual File B submission of a version. The TOTP code belongs to the second request of the step-up, so this route asks the API for the
 * `file_b_start` challenge on the version and sends the start with it in the same call. The code is only forwarded.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const b = (await req.json().catch(() => null)) as { versionId?: unknown; shippingAccountId?: unknown; code?: unknown; idempotencyKey?: unknown } | null;
  if (
    !b ||
    typeof b.versionId !== 'string' || !UUID.test(b.versionId) ||
    typeof b.shippingAccountId !== 'string' || !UUID.test(b.shippingAccountId) ||
    typeof b.idempotencyKey !== 'string' || !UUID.test(b.idempotencyKey) ||
    typeof b.code !== 'string' || !isTotpCode(b.code)
  ) {
    return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  }
  const challenge = await api<{ challengeId?: string }>('/api/v1/step-up/challenges', { method: 'POST', body: { action: 'file_b_start', targetType: 'export_version', targetId: b.versionId } });
  if (challenge.status !== 201 || typeof challenge.body.challengeId !== 'string') return NextResponse.json(challenge.body, { status: challenge.status });
  const r = await api(fillPath('/api/v1/export-versions/{id}/file-b-start', { id: b.versionId }), {
    method: 'POST',
    body: { challengeId: challenge.body.challengeId, code: b.code, shippingAccountId: b.shippingAccountId },
    headers: { 'Idempotency-Key': b.idempotencyKey },
  });
  return NextResponse.json(r.body, { status: r.status });
}
