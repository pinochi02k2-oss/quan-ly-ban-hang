import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, forward, sameOrigin } from '../../../../lib/bff';
import { COOKIE } from '../../../../lib/session';

/** Returns the TOTP secret for the authenticator app (shown once, never stored by the web app). */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const r = await forward('/auth/mfa/enroll', { method: 'POST', token: req.cookies.get(COOKIE.access)?.value });
  return NextResponse.json(r.body, { status: r.status });
}
