import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../../lib/bff';
import { fillPath } from '../../../../lib/format';
import { api } from '../../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Marks one notification (or all of the caller's) read. The API only ever touches the caller's own. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const body = (await req.json().catch(() => null)) as { id?: unknown; all?: unknown } | null;
  if (body?.all === true) {
    const r = await api('/api/v1/notifications/read-all', { method: 'POST' });
    return NextResponse.json(r.body, { status: r.status });
  }
  if (typeof body?.id !== 'string' || !UUID.test(body.id)) return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  const r = await api(fillPath('/api/v1/notifications/{id}/read', { id: body.id }), { method: 'POST' });
  return NextResponse.json(r.body, { status: r.status });
}
