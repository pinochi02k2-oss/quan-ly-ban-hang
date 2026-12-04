import type { NextRequest } from 'next/server';
import { forbiddenOrigin, forward, sameOrigin, sessionResponse } from '../../../../lib/bff';

export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const r = await forward('/auth/login/mfa', { method: 'POST', body: await req.json() });
  return sessionResponse(r.status, r.body);
}
