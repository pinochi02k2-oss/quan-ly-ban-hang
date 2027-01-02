import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { fillPath } from '../../../lib/format';
import { foundProduct, type Product } from '../../../lib/goods';
import { answerFor, goodsLiveCall } from '../../../lib/goods-and-live';
import type { Livestream } from '../../../lib/livestreams';
import { api } from '../../../lib/session';

/**
 * The writes of the pages for goods, livestreams and the settings of the shop. `goodsLiveCall` has the list of them; the API decides
 * everything. The browser gets an id, three numbers or a code.
 */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const call = goodsLiveCall(await req.json().catch(() => null));
  if (!call) return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  const r = await api<unknown>(fillPath(call.path, { id: call.id }), { method: call.method, body: call.body, headers: call.headers });
  return NextResponse.json(answerFor(call.name, r.status, r.body), { status: r.status < 300 ? 200 : r.status });
}

/** What two forms look up before they send: goods for a live code (`?what=goods&q=…`), and the livestreams that are there already (`?what=livestreams`). */
export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const what = searchParams.get('what');
  const q = searchParams.get('q')?.trim() ?? '';
  if (what === 'goods' && q && q.length <= 100) {
    const r = await api<{ items?: Product[]; code?: string; nextCursor?: string | null }>(`/api/v1/products?${new URLSearchParams({ status: 'active', limit: '20', q }).toString()}`);
    return NextResponse.json(r.status === 200 ? { items: r.body.items!.map(foundProduct), more: r.body.nextCursor !== null } : { code: r.body.code }, { status: r.status });
  }
  if (what === 'livestreams') {
    const r = await api<{ items?: Livestream[]; code?: string }>('/api/v1/livestreams?limit=50');
    return NextResponse.json(r.status === 200 ? { items: r.body.items } : { code: r.body.code }, { status: r.status });
  }
  return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
}
