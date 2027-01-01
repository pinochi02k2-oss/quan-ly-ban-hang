import { NextResponse, type NextRequest } from 'next/server';
import { fillPath } from '../../../lib/format';
import { api } from '../../../lib/session';

/** The wards of one province (`?province=01`), for the form of a new address. */
export async function GET(req: NextRequest) {
  const code = req.nextUrl.searchParams.get('province') ?? '';
  if (!/^\d{2}$/.test(code)) return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  const r = await api(fillPath('/api/v1/admin-units/provinces/{code}/wards', { code }));
  return NextResponse.json(r.body, { status: r.status });
}
