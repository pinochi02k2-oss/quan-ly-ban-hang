import { NextResponse, type NextRequest } from 'next/server';
import { fillPath } from '../../../../lib/format';
import { apiRaw } from '../../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Passes the exact stored bytes through (the API audits the download and sends the checksum header). */
export async function GET(_req: NextRequest, { params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  if (!UUID.test(id)) return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  const res = await apiRaw(fillPath('/api/v1/export-files/{id}/download', { id }), { accept: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet' });
  if (!res.ok) return NextResponse.json(await res.json().catch(() => ({ code: 'DOWNLOAD_FAILED' })), { status: res.status });
  const headers = new Headers({ 'Cache-Control': 'no-store' });
  for (const h of ['content-type', 'content-disposition', 'content-length', 'x-content-sha256']) {
    const v = res.headers.get(h);
    if (v) headers.set(h, v);
  }
  return new NextResponse(await res.arrayBuffer(), { status: 200, headers });
}
