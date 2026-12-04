import type { NextRequest } from 'next/server';
import { forbiddenOrigin, forward, sameOrigin, sessionResponse } from '../../../../lib/bff';
import { COOKIE } from '../../../../lib/session';

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const r = await forward('/auth/mfa/activate', { method: 'POST', body: await req.json(), token: req.cookies.get(COOKIE.access)?.value });
  return sessionResponse(r.status, r.body);
}
