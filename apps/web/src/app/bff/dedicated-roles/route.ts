import { NextResponse, type NextRequest } from 'next/server';
import { forbiddenOrigin, sameOrigin } from '../../../lib/bff';
import { isDedicatedRole } from '../../../lib/dedicated-roles';
import { fillPath } from '../../../lib/format';
import { api } from '../../../lib/session';

const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

/** Grants or revokes one dedicated carrier role of a member. The API decides who may (the shop owner only) and for whom. */
export async function POST(req: NextRequest) {
  if (!sameOrigin(req)) return forbiddenOrigin();
  const b = (await req.json().catch(() => null)) as { membershipId?: unknown; role?: unknown; action?: unknown; reason?: unknown } | null;
  const reason = typeof b?.reason === 'string' ? b.reason.trim() : '';
  if (
    !b ||
    typeof b.membershipId !== 'string' ||
    !UUID.test(b.membershipId) ||
    typeof b.role !== 'string' ||
    !isDedicatedRole(b.role) ||
    (b.action !== 'grant' && b.action !== 'revoke') ||
    reason.length < 3 ||
    reason.length > 500
  ) {
    return NextResponse.json({ code: 'VALIDATION_FAILED' }, { status: 400 });
  }
  const path = b.action === 'grant' ? '/api/v1/members/{id}/dedicated-roles/grant' : '/api/v1/members/{id}/dedicated-roles/revoke';
  const r = await api(fillPath(path, { id: b.membershipId }), { method: 'POST', body: { role: b.role, reason } });
  return NextResponse.json(r.body, { status: r.status });
}
