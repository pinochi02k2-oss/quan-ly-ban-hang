import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, forward, sameOrigin } from '../../../lib/bff';
import { COOKIE } from '../../../lib/session';

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  await forward('/auth/logout', { method: 'POST', token: req.cookies.get(COOKIE.access)?.value });
  const res = NextResponse.json({ ok: true });
  for (const name of Object.values(COOKIE)) res.cookies.delete(name);
  return res;
}
