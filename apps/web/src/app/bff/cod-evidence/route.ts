import { NextResponse, type NextRequest } from 'next/server';
import { passFile } from '../../../lib/bff';
import { fillPath } from '../../../lib/format';
import { isUuid } from '../../../lib/holds';
import { apiRaw } from '../../../lib/session';

/** Downloads the file behind the closing of an exception about the COD (`?id=<uuid>`). No Origin check, as in `hold-evidence`. */
export async function GET(req: NextRequest) {
  const id = req.nextUrl.searchParams.get('id');
  if (!isUuid(id)) return NextResponse.json({ code: 'NOT_FOUND' }, { status: 404 });
  return passFile(await apiRaw(fillPath('/api/v1/cod-exceptions/{id}/evidence', { id }), { accept: 'application/pdf, image/png, image/jpeg' }));
}
