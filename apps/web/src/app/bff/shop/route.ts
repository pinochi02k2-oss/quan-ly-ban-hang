import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { COOKIE, cookieOptions } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Operator selects (or clears) the shop to act in. The API re-checks the assignment on every request. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const body = (await req.json()) as { tenantId?: unknown };
  const res = NextResponse.json({ ok: true });
  if (typeof body.tenantId === 'string' && UUID.test(body.tenantId)) res.cookies.set(COOKIE.shop, body.tenantId, cookieOptions(8 * 3600));
  else res.cookies.delete(COOKIE.shop);
  return res;
}
