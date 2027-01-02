import 'server-only';
import { headers as incoming } from 'next/headers';
import { NextResponse, type NextRequest } from 'next/server';
import { isSameOrigin } from './same-origin';
import { API_URL, COOKIE, cookieOptions } from './session';
import { visitorHeaders } from './visitor';

/** CSRF defence for cookie-authenticated BFF routes: same-origin only (plus SameSite=Strict cookies). */
export const sameOrigin = (req: NextRequest): boolean => isSameOrigin(req.headers.get('origin'), req.headers.get('host'));

export const forbiddenOrigin = () => NextResponse.json({ code: 'FORBIDDEN_ORIGIN' }, { status: 403 });

export async function forward(path: string, init: { method: string; body?: unknown; token?: string; shop?: string }) {
  const headers: Record<string, string> = { Accept: 'application/json', ...visitorHeaders(await incoming()) };
  if (init.body !== undefined) headers['Content-Type'] = 'application/json';
  if (init.token) headers.Authorization = `Bearer ${init.token}`;
  if (init.shop) headers['X-Tenant-Id'] = init.shop;
  const res = await fetch(`${API_URL}${path}`, {
    method: init.method,
    headers,
    body: init.body === undefined ? undefined : JSON.stringify(init.body),
    cache: 'no-store',
  });
  const text = await res.text();
  const body: unknown = text ? JSON.parse(text) : null;
  return { status: res.status, body };
}

/** Passes the exact bytes of a stored file through as the API sends them (an attachment with its digest), or the refusal. */
export async function passFile(res: Response): Promise<NextResponse> {
  if (!res.ok) return NextResponse.json(await res.json().catch(() => ({ code: 'DOWNLOAD_FAILED' })), { status: res.status });
  const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  for (const h of ['content-type', 'content-disposition', 'content-length', 'x-content-sha256']) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new NextResponse(await res.arrayBuffer(), { status: 200, headers });
}

interface TokenBody {
  status?: string;
  accessToken?: string;
  refreshToken?: string;
  expiresIn?: number;
  mfaToken?: string;
}

/**
 * Moves tokens from an API auth response into httpOnly cookies and returns only the non-secret
 * part to the browser.
 */
export function sessionResponse(status: number, raw: unknown): NextResponse {
  const body = (raw ?? {}) as TokenBody & Record<string, unknown>;
  if (status !== 200) return NextResponse.json(body, { status });
  const res = NextResponse.json({ status: body.status, mfaToken: body.mfaToken }, { status: 200 });
  if (body.accessToken) res.cookies.set(COOKIE.access, body.accessToken, cookieOptions(body.expiresIn ?? 900));
  if (body.refreshToken) res.cookies.set(COOKIE.refresh, body.refreshToken, cookieOptions(14 * 24 * 3600));
  return res;
}
