import { NextResponse, type NextRequest } from 'next/server';
import { fillPath } from '../../../lib/format';
import { isUuid } from '../../../lib/holds';
import { apiRaw } from '../../../lib/session';

/**
 * Downloads the evidence file of one hold event (`?order=<uuid>&event=<uuid>`). The API checks `read_evidence`, re-hashes the bytes
 * and audits each read; this route only passes the bytes through, as an attachment that is never cached or sniffed. No Origin check:
 * a link click sends no Origin header (as for the export-file download); the protection is the Strict session cookie and the API check.
 */
export async function GET(req: NextRequest) {
  const order = req.nextUrl.searchParams.get('order');
  const event = req.nextUrl.searchParams.get('event');
  if (!isUuid(order) || !isUuid(event)) return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  const res = await apiRaw(fillPath('/api/v1/orders/{id}/hold/events/{eventId}/evidence', { id: order, eventId: event }), { accept: 'application/pdf, image/png, image/jpeg' });
  if (!res.ok) return NextResponse.json(await res.json().catch(() => ({ code: 'DOWNLOAD_FAILED' })), { status: res.status });
  const headers = new Headers({ 'Cache-Control': 'no-store', 'X-Content-Type-Options': 'nosniff' });
  for (const h of ['content-type', 'content-disposition', 'content-length', 'x-content-sha256']) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new NextResponse(await res.arrayBuffer(), { status: 200, headers });
}
