import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { fillPath } from '../../../lib/format';
import { api } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/**
 * Forwards an approval decision to the API with the session token and the browser's Idempotency-Key
 * (a double click replays instead of deciding twice). The API validates the decision itself (V-1..V-9).
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const body = (await req.json().catch(() => null)) as { versionId?: unknown; idempotencyKey?: unknown; decision?: unknown } | null;
  if (!body || typeof body.versionId !== 'string' || !UUID.test(body.versionId) || typeof body.idempotencyKey !== 'string' || !UUID.test(body.idempotencyKey) || typeof body.decision !== 'object' || body.decision === null) {
    return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  }
  const r = await api(fillPath('/api/v1/export-versions/{id}/approval-decisions', { id: body.versionId }), {
    method: 'POST',
    body: body.decision,
    headers: { 'Idempotency-Key': body.idempotencyKey },
  });
  return NextResponse.json(r.body, { status: r.status });
}
