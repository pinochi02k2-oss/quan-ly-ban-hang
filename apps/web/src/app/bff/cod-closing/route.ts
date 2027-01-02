import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { isEvidenceBody } from '../../../lib/evidence';
import { fillPath } from '../../../lib/format';
import { isUuid } from '../../../lib/holds';
import { api } from '../../../lib/session';

/** Closes an exception about the COD with a reason and a file. The API decides everything; its refusal is passed on, with the COD of now. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const b = (await req.json().catch(() => null)) as { id?: unknown; key?: unknown; liveCod?: unknown; reason?: unknown; evidence?: unknown } | null;
  const reason = typeof b?.reason === 'string' ? b.reason.trim() : '';
  if (!b || typeof b.id !== 'string' || !isUuid(b.id) || typeof b.key !== 'string' || !isUuid(b.key) || (b.liveCod !== null && (typeof b.liveCod !== 'string' || !/^\d{1,19}$/.test(b.liveCod))) || reason.length < 1 || reason.length > 500 || !isEvidenceBody(b.evidence))
    return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  const { contentType, base64 } = b.evidence;
  const r = await api(fillPath('/api/v1/cod-exceptions/{id}/closing', { id: b.id }), { method: 'POST', body: { liveCod: b.liveCod, reason, evidence: { contentType, base64 } }, headers: { 'Idempotency-Key': b.key } });
  return NextResponse.json(r.body, { status: r.status });
}
