import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../../lib/bff';
import { writeCall } from '../../../../lib/change-form';
import { fillPath } from '../../../../lib/format';
import { api } from '../../../../lib/session';

/**
 * The writes of the screens that change orders: requests for those that a carrier has (step E4 of 11.E), the comments that wait, and the
 * edit page. `writeCall` knows which route of the API each one is.
 * The API decides everything. The browser gets the id of what was made or the refusal, not the order with the address of the buyer.
 */
export async function POST(req: NextRequest, { params }: { params: Promise<{ action: string }> }) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const call = writeCall((await params).action, await req.json().catch(() => null));
  if (!call) return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  const r = await api<{ id?: string } | null>(fillPath(call.path, { id: call.id }), { method: call.method, body: call.body, headers: call.headers });
  return NextResponse.json(r.status < 300 ? { id: r.body?.id } : r.body, { status: r.status });
}
