import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { CARRIER_CODE, checkCsv } from '../../../lib/file-b';
import { fillPath } from '../../../lib/format';
import { api } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Imports a carrier portal's result file (CSV text) for a version. The API matches the rows and decides what is accepted. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const b = (await req.json().catch(() => null)) as { versionId?: unknown; carrierCode?: unknown; filename?: unknown; csv?: unknown; idempotencyKey?: unknown } | null;
  const filename = typeof b?.filename === 'string' ? b.filename.trim() : '';
  if (
    !b ||
    typeof b.versionId !== 'string' || !UUID.test(b.versionId) ||
    typeof b.idempotencyKey !== 'string' || !UUID.test(b.idempotencyKey) ||
    typeof b.carrierCode !== 'string' || !CARRIER_CODE.test(b.carrierCode) ||
    filename.length < 1 || filename.length > 200 ||
    typeof b.csv !== 'string' || !checkCsv(b.csv).ok
  ) {
    return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  }
  const r = await api(fillPath('/api/v1/export-versions/{id}/carrier-results/import', { id: b.versionId }), {
    method: 'POST',
    body: { carrierCode: b.carrierCode, filename, csv: b.csv },
    headers: { 'Idempotency-Key': b.idempotencyKey },
  });
  return NextResponse.json(r.body, { status: r.status });
}
