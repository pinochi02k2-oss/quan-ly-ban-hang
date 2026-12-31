import { NextResponse, type NextRequest } from 'next/server';
import { fillPath } from '../../../lib/format';
import { isUuid } from '../../../lib/holds';
import { api } from '../../../lib/session';

/** The goods of the shop with every word of `q`, for one order (`?order=…&q=…`). */
export async function GET(req: NextRequest) {
  const { searchParams } = req.nextUrl;
  const id = searchParams.get('order');
  const q = searchParams.get('q')?.trim();
  if (!isUuid(id) || !q || q.length > 100) return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  const r = await api(`${fillPath('/api/v1/orders/{id}/goods', { id })}?${new URLSearchParams({ q }).toString()}`);
  return NextResponse.json(r.body, { status: r.status });
}
