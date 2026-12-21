import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CarrierAdapters, type ShippingAccountRow } from '../src/modules/shipping/application/ports';
import { SubmitApprovedItem } from '../src/modules/shipping/application/submit-approved-item';
import type { SimulatedCarrier } from '../src/modules/shipping/infrastructure/simulated-carrier';
import { addMember, createUser } from '../src/modules/tenancy/infrastructure/provisioning';
import { totp } from '../src/shared/infrastructure/security/totp';
import { approvedScenario } from './support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { createWorld, type TestTenant, type TestUser, type World } from './support/world';

const PDF = Buffer.from('%PDF-1.4\n% evidence\n').toString('base64');
const REPORT_REASON = 'khách báo có hai vận đơn — danh sách';
/** What approvedScenario writes as the delivery address of its orders: personal data that no list may carry. */
const PII = ['0912345678', 'Người nhận', '5 Hàng Bài'];

interface HoldItem {
  holdId: string;
  orderId: string;
  state: string;
  caseNo: number;
  openedAt: string;
  resolvedAt: string | null;
  resolvedBy: string | null;
  eventsInCase: number;
  lastEventAt: string | null;
}
interface ResultItem {
  resultId: string;
  orderId: string;
  batchId: string;
  versionId: string;
  carrierCode: string;
  source: string;
  status: string;
  clientOrderCode: string;
  isSimulated: boolean;
  createdAt: string;
  uncertainAt: string | null;
  openRequest: { id: string; requestedBy: string | null; reason: string; createdAt: string } | null;
  awaitingIndependentResolver: boolean;
}

/**
 * The two reconciliation work lists (Phase 11 follow-up; TEST_STRATEGY RQL-01 … RQL-07): `GET /order-holds` and
 * `GET /carrier-results/awaiting-reconciliation`. Tenant isolation, the permission of each, keyset pagination oldest
 * first, the filters, and no personal data.
 */
describe('reconciliation lists: GET /order-holds and GET /carrier-results/awaiting-reconciliation', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  const tok: Record<'owner' | 'staff' | 'ownerB' | 'staffB' | 'resolver' | 'resolverB', string> = { owner: '', staff: '', ownerB: '', staffB: '', resolver: '', resolverB: '' };
  let resolver: TestUser;
  const social: Record<'a' | 'b', string> = { a: '', b: '' };
  const account: Partial<Record<'a' | 'b', ShippingAccountRow>> = {};

  const makeMember = async (tenant: TestTenant, name: string, roleCodes: string[]): Promise<TestUser> => {
    const sfx = randomBytes(3).toString('hex');
    const password = `Pw-${randomBytes(9).toString('base64url')}`;
    const email = `${name}.${sfx}@example.test`;
    const id = await createUser(admin, { email, displayName: `${name} ${sfx}`, password });
    return { id, email, password, membershipId: await addMember(admin, { tenantId: tenant.id, userId: id, roleCodes }) };
  };
  /** A shop manager with the hold resolver role, TOTP enrolled by the first login. */
  const holdResolver = async (tenant: TestTenant, ownerToken: string) => {
    const u = await makeMember(tenant, 'resolver', ['shop_manager']);
    const g = await h.http().post(`/members/${u.membershipId}/dedicated-roles/grant`).set(bearer(ownerToken)).send({ role: 'carrier_reconciliation_resolver', reason: 'đối soát' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    const token = (await login(h, u, tenant.slug)).accessToken;
    return { u, token };
  };
  const newAccount = async (ownerToken: string) =>
    (
      await h
        .http()
        .post('/shipping-accounts')
        .set(bearer(ownerToken))
        .send({ carrierCode: 'GHN', displayName: 'GHN mô phỏng', simulated: true, pickup: { name: 'Kho', phone: '0901234567', addressLine: '12 Lê Lợi, kho 2', provinceCode: '01', wardCode: '00004' } })
    ).body as ShippingAccountRow;
  const newSocial = async (ownerToken: string) => ((await h.http().post('/social-accounts').set(bearer(ownerToken)).send({ platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string }).id;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'rql');
    h = await createHarness();
    tok.owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    tok.staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    tok.ownerB = (await login(h, world.b.owner, world.b.slug)).accessToken;
    tok.staffB = (await login(h, world.b.staff, world.b.slug)).accessToken;
    social.a = await newSocial(tok.owner);
    social.b = await newSocial(tok.ownerB);
    account.a = await newAccount(tok.owner);
    account.b = await newAccount(tok.ownerB);
    const r = await holdResolver(world.a, tok.owner);
    resolver = r.u;
    tok.resolver = r.token;
    tok.resolverB = (await holdResolver(world.b, tok.ownerB)).token;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  const scenario = (t: 'a' | 'b' = 'a') =>
    approvedScenario(h, admin, t === 'a' ? { tenantId: world.a.id, owner: tok.owner, staff: tok.staff, socialAccountId: social.a } : { tenantId: world.b.id, owner: tok.ownerB, staff: tok.staffB, socialAccountId: social.b });
  const report = async (orderId: string, token = tok.owner) => {
    const r = await h.http().post(`/orders/${orderId}/hold-reports`).set(bearer(token)).set('Idempotency-Key', randomUUID()).send({ carrierCode: 'GHN', waybill: `GHN-LATE-${randomUUID().slice(0, 6)}`, reason: REPORT_REASON });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
  };
  const sim = (t: 'a' | 'b') => h.app.get(CarrierAdapters).for(account[t]!) as SimulatedCarrier;
  const faults = (t: 'a' | 'b', list: string[]) => h.http().post(`/shipping-accounts/${account[t]!.id}/simulator/faults`).set(bearer(t === 'a' ? tok.owner : tok.ownerB)).send({ faults: list });
  const submit = (t: 'a' | 'b', approvalItemId: string) => h.app.get(SubmitApprovedItem).execute({ tenantId: t === 'a' ? world.a.id : world.b.id, userId: null }, { approvalItemId, shippingAccountId: account[t]!.id });
  const resultOf = async (approvalItemId: string) => (await admin.query<{ id: string }>('SELECT id FROM carrier_batch_results WHERE approval_item_id = $1', [approvalItemId])).rows[0]!.id;
  /** A lost answer: the row is UNKNOWN_NEEDS_RECONCILIATION (no request). */
  const unknownRow = async (t: 'a' | 'b', approvalItemId: string) => {
    await faults(t, ['TIMEOUT_BEFORE_CREATE']);
    expect(await submit(t, approvalItemId)).toMatchObject({ outcome: 'UNKNOWN_NEEDS_RECONCILIATION' });
    return resultOf(approvalItemId);
  };
  /** A lost answer, then an unverifiable absence: MANUAL_RECONCILIATION with its system request. */
  const manualRow = async (t: 'a' | 'b', approvalItemId: string) => {
    await unknownRow(t, approvalItemId);
    const adapter = sim(t);
    const declared = adapter.capabilities;
    Object.defineProperty(adapter, 'capabilities', { value: { ...declared, absenceProof: null }, configurable: true });
    try {
      expect(await submit(t, approvalItemId)).toMatchObject({ outcome: 'MANUAL_RECONCILIATION' });
    } finally {
      Object.defineProperty(adapter, 'capabilities', { value: declared, configurable: true });
    }
    return resultOf(approvalItemId);
  };

  const holds = (token: string, query = '') => h.http().get(`/order-holds${query}`).set(bearer(token)).then((r) => r);
  const awaiting = (token: string, query = '') => h.http().get(`/carrier-results/awaiting-reconciliation${query}`).set(bearer(token)).then((r) => r);
  /** Every page of a list, following nextCursor; checks that each page holds at most `limit` items. */
  const walk = async <T>(get: (query: string) => Promise<{ status: number; body: { items: T[]; nextCursor: string | null } }>, base: string, limit: number) => {
    const all: T[] = [];
    let cursor: string | null = null;
    for (let pages = 0; pages < 200; pages++) {
      const q = new URLSearchParams(base);
      q.set('limit', String(limit));
      if (cursor) q.set('cursor', cursor);
      const r = await get(`?${q.toString()}`);
      expect(r.status, JSON.stringify(r.body)).toBe(200);
      expect(r.body.items.length).toBeLessThanOrEqual(limit);
      all.push(...r.body.items);
      cursor = r.body.nextCursor;
      if (!cursor) return all;
      expect(r.body.items.length).toBe(limit); // a page before the last is full
    }
    throw new Error('too many pages');
  };
  const noPii = (body: unknown) => {
    const text = JSON.stringify(body);
    for (const s of PII) expect(text, s).not.toContain(s);
    expect(text).not.toMatch(/"(storageKey|evidenceStorageKey|sha256|evidence|phone|address|shipTo|recipientName|customerId|displayName)"/i);
  };

  it('RQL-01 open holds, oldest first, keyset paginated: every page in order, no repeat and no gap, a tie on opened_at broken by id; nextCursor null on the last page', async () => {
    const s = [await scenario(), await scenario()];
    const orders = [s[0]!.orders.deposit, s[0]!.orders.paid, s[1]!.orders.deposit];
    for (const o of orders) await report(o);
    // Two holds opened in the same microsecond: the id decides, and a page boundary between them loses nothing.
    await admin.query('ALTER TABLE order_holds DISABLE TRIGGER USER');
    try {
      await admin.query("UPDATE order_holds SET opened_at = '2026-12-20T01:02:03.456789Z' WHERE order_id = ANY($1::uuid[])", [orders.slice(1)]);
    } finally {
      await admin.query('ALTER TABLE order_holds ENABLE TRIGGER USER');
    }
    const one = await walk<HoldItem>((q) => holds(tok.resolver, q), '', 1);
    const two = await walk<HoldItem>((q) => holds(tok.resolver, q), 'state=OPEN', 2);
    const all = (await holds(tok.resolver, '?limit=100')).body as { items: HoldItem[]; nextCursor: string | null };
    expect(all.nextCursor).toBeNull();
    for (const list of [one, two]) expect(list.map((i) => i.holdId)).toEqual(all.items.map((i) => i.holdId));
    expect(new Set(all.items.map((i) => i.holdId)).size).toBe(all.items.length);
    const key = (i: HoldItem) => `${i.openedAt}|${i.holdId}`;
    const sorted = [...all.items].sort((x, y) => (new Date(x.openedAt).getTime() - new Date(y.openedAt).getTime()) || (x.holdId < y.holdId ? -1 : x.holdId > y.holdId ? 1 : 0));
    expect(all.items.map(key)).toEqual(sorted.map(key));
    const mine = all.items.filter((i) => orders.includes(i.orderId));
    expect(mine.map((i) => i.orderId).sort()).toEqual([...orders].sort());
    for (const i of mine) expect(i).toMatchObject({ state: 'OPEN', caseNo: 1, resolvedAt: null, resolvedBy: null, eventsInCase: 1, lastEventAt: expect.any(String) });
    const tied = all.items.filter((i) => orders.slice(1).includes(i.orderId));
    expect(tied.map((i) => i.openedAt)).toEqual(['2026-12-20T01:02:03.456Z', '2026-12-20T01:02:03.456Z']);
    expect(tied[0]!.holdId < tied[1]!.holdId).toBe(true);
  });

  it('RQL-02 state=RESOLVED lists resolved holds only; a hold reopened as case 2 is OPEN again with its own counts', async () => {
    const s = await scenario();
    const o = s.orders.deposit;
    await report(o);
    await report(o); // evidence added to the same case
    expect(((await holds(tok.resolver, '?limit=100')).body.items as HoldItem[]).find((i) => i.orderId === o)).toMatchObject({ state: 'OPEN', caseNo: 1, eventsInCase: 2 });
    h.clock.advance(16 * 60_000);
    const c = await h.http().post('/step-up/challenges').set(bearer(tok.resolver)).send({ action: 'shipment_hold_resolve', targetType: 'order', targetId: o });
    expect(c.status, JSON.stringify(c.body)).toBe(201);
    const r = await h
      .http()
      .post(`/orders/${o}/hold-resolution`)
      .set(bearer(tok.resolver))
      .set('Idempotency-Key', randomUUID())
      .send({ challengeId: c.body.challengeId, code: totp(resolver.totpSecret!, h.clock.now()), decision: 'NO_DUPLICATE', reason: 'báo nhầm', evidence: { contentType: 'application/pdf', base64: PDF } });
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    const open = (await walk<HoldItem>((q) => holds(tok.resolver, q), 'state=OPEN', 50)).map((i) => i.orderId);
    const resolved = await walk<HoldItem>((q) => holds(tok.resolver, q), 'state=RESOLVED', 50);
    expect(open).not.toContain(o);
    expect(resolved.every((i) => i.state === 'RESOLVED')).toBe(true);
    expect(resolved.find((i) => i.orderId === o)).toMatchObject({ state: 'RESOLVED', caseNo: 1, resolvedBy: resolver.id, eventsInCase: 3, resolvedAt: expect.any(String) });
    await report(o); // case 2
    expect(((await holds(tok.resolver, '?limit=100')).body.items as HoldItem[]).find((i) => i.orderId === o)).toMatchObject({ state: 'OPEN', caseNo: 2, eventsInCase: 1, resolvedAt: null, resolvedBy: null });
    expect((await walk<HoldItem>((q) => holds(tok.resolver, q), 'state=RESOLVED', 50)).map((i) => i.orderId)).not.toContain(o);
  });

  it('RQL-03 tenant isolation: neither list of a shop ever shows a row of another shop, both ways', async () => {
    const a = await scenario('a');
    const b = await scenario('b');
    await report(a.orders.deposit, tok.owner);
    await report(b.orders.deposit, tok.ownerB);
    const aRow = await manualRow('a', a.paid.id);
    const bRow = await manualRow('b', b.paid.id);
    const aHolds = await walk<HoldItem>((q) => holds(tok.resolver, q), '', 100);
    const bHolds = await walk<HoldItem>((q) => holds(tok.resolverB, q), '', 100);
    expect(aHolds.map((i) => i.orderId)).toContain(a.orders.deposit);
    expect(aHolds.map((i) => i.orderId)).not.toContain(b.orders.deposit);
    expect(bHolds.map((i) => i.orderId)).toEqual([b.orders.deposit]);
    const aRows = await walk<ResultItem>((q) => awaiting(tok.owner, q), '', 100);
    const bRows = await walk<ResultItem>((q) => awaiting(tok.ownerB, q), '', 100);
    expect(aRows.map((i) => i.resultId)).toContain(aRow);
    expect(aRows.map((i) => i.resultId)).not.toContain(bRow);
    expect(bRows.map((i) => i.resultId)).toEqual([bRow]);
    const aText = JSON.stringify([aHolds, aRows]);
    for (const id of [b.orders.deposit, b.orders.paid, b.versionId, b.batchId, bRow, world.b.id]) expect(aText).not.toContain(id);
  });

  it('RQL-04 permissions: the hold list needs shipments.reconciliation.read_evidence, the carrier list shipments.dispatch (the permissions of the routes of one hold and one row); other roles are refused 403', async () => {
    for (const t of [tok.owner, tok.staff]) expect((await holds(t)).status).toBe(403); // neither holds the hold resolver's read permission
    expect((await holds(tok.resolver)).status).toBe(200);
    expect((await awaiting(tok.owner)).status).toBe(200);
    // A system role of this shop without shipments.dispatch (found, not assumed).
    const lacking = (
      await admin.query<{ code: string }>(
        "SELECT r.code FROM roles r WHERE r.tenant_id = $1 AND r.is_system AND NOT EXISTS (SELECT 1 FROM role_permissions rp WHERE rp.tenant_id = r.tenant_id AND rp.role_id = r.id AND rp.permission_code = 'shipments.dispatch') AND r.code IN ('order_staff', 'shop_admin') ORDER BY r.code LIMIT 1",
        [world.a.id],
      )
    ).rows[0];
    expect(lacking, 'a role without shipments.dispatch').toBeDefined();
    const viewer = await makeMember(world.a, 'viewer', [lacking!.code]);
    const viewerToken = (await login(h, viewer, world.a.slug)).accessToken;
    expect((await awaiting(viewerToken)).status).toBe(403);
    expect((await holds(viewerToken)).status).toBe(403);
    expect((await h.http().get('/order-holds')).status).toBe(401);
    expect((await h.http().get('/carrier-results/awaiting-reconciliation')).status).toBe(401);
  });

  it('RQL-05 carrier list: only the three awaiting statuses, oldest first, paginated; filters by status, carrier, open request and awaiting resolver; the flag matches the single-row view', async () => {
    const s = await scenario();
    const s2 = await scenario();
    const unknown = await unknownRow('a', s.deposit.id);
    const manual = await manualRow('a', s.paid.id);
    await faults('a', []);
    expect(await submit('a', s2.paid.id)).toMatchObject({ outcome: 'SUCCEEDED' });
    const settled = await resultOf(s2.paid.id);
    const all = await walk<ResultItem>((q) => awaiting(tok.owner, q), '', 1);
    expect(all.map((i) => i.resultId)).toEqual((await walk<ResultItem>((q) => awaiting(tok.owner, q), '', 100)).map((i) => i.resultId));
    expect(new Set(all.map((i) => i.resultId)).size).toBe(all.length);
    expect(all.every((i) => ['UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING'].includes(i.status))).toBe(true);
    expect(all.map((i) => i.resultId)).not.toContain(settled);
    const times = all.map((i) => new Date(i.createdAt).getTime());
    expect(times).toEqual([...times].sort((x, y) => x - y));
    const u = all.find((i) => i.resultId === unknown)!;
    const m = all.find((i) => i.resultId === manual)!;
    expect(u).toMatchObject({ status: 'UNKNOWN_NEEDS_RECONCILIATION', orderId: s.orders.deposit, batchId: s.batchId, versionId: s.versionId, carrierCode: 'GHN', source: 'API', isSimulated: true, openRequest: null, awaitingIndependentResolver: false });
    expect(m).toMatchObject({ status: 'MANUAL_RECONCILIATION', orderId: s.orders.paid, openRequest: { id: expect.any(String), reason: expect.any(String) }, awaitingIndependentResolver: true }); // no carrier_outcome_resolver in this shop
    for (const row of [u, m]) {
      const view = await h.http().get(`/carrier-results/${row.resultId}/resolution-status`).set(bearer(tok.owner));
      expect(view.body).toMatchObject({ status: row.status, awaitingIndependentResolver: row.awaitingIndependentResolver, openRequest: row.openRequest ? { id: row.openRequest.id } : null });
    }
    const ids = async (q: string) => (await walk<ResultItem>((x) => awaiting(tok.owner, x), q, 100)).map((i) => i.resultId);
    expect(await ids('status=UNKNOWN_NEEDS_RECONCILIATION')).toContain(unknown);
    expect(await ids('status=UNKNOWN_NEEDS_RECONCILIATION')).not.toContain(manual);
    expect(await ids('status=MANUAL_RECONCILIATION')).toEqual(expect.arrayContaining([manual]));
    expect(await ids('status=MANUAL_RECONCILIATION')).not.toContain(unknown);
    expect(await ids('hasOpenRequest=true')).toContain(manual);
    expect(await ids('hasOpenRequest=true')).not.toContain(unknown);
    expect(await ids('hasOpenRequest=false')).toContain(unknown);
    expect(await ids('hasOpenRequest=false')).not.toContain(manual);
    expect(await ids('awaitingIndependentResolver=true')).toContain(manual);
    expect(await ids('awaitingIndependentResolver=true')).not.toContain(unknown);
    expect(await ids('awaitingIndependentResolver=false')).not.toContain(manual);
    expect(await ids('carrierCode=GHTK')).toEqual([]);
    expect(await ids('carrierCode=GHN&status=MANUAL_RECONCILIATION&hasOpenRequest=true&awaitingIndependentResolver=true')).toContain(manual);
    // An enrolled, independent outcome resolver ends the wait in the list as in the view.
    const r = await makeMember(world.a, 'outcome', ['shop_manager']);
    const g = await h.http().post(`/members/${r.membershipId}/dedicated-roles/grant`).set(bearer(tok.owner)).send({ role: 'carrier_outcome_resolver', reason: 'đối soát' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    await login(h, r, world.a.slug);
    expect(await ids('awaitingIndependentResolver=true')).not.toContain(manual);
    expect(await ids('awaitingIndependentResolver=false')).toContain(manual);
  });

  it('RQL-06 the query is checked at the boundary: an unknown parameter, a forged cursor or one with a date that does not exist, a limit out of range, a status that does not await and a flag that is not true/false are 400', async () => {
    const forged = Buffer.from(`2026-12-20T00:00:00.000000Z|${randomUUID()}|x`).toString('base64url');
    const badTime = Buffer.from(`2026-12-20 00:00|${randomUUID()}`).toString('base64url');
    const noSuchDay = Buffer.from(`2026-02-30T00:00:00.000000Z|${randomUUID()}`).toString('base64url');
    const noSuchHour = Buffer.from(`2026-12-20T25:61:00.000000Z|${randomUUID()}`).toString('base64url');
    for (const q of ['?foo=1', `?cursor=${forged}`, `?cursor=${badTime}`, `?cursor=${noSuchDay}`, `?cursor=${noSuchHour}`, '?cursor=%27%3B--', '?limit=0', '?limit=101', '?state=CLEAR']) {
      const r = await holds(tok.resolver, q);
      expect([q, r.status, r.body.code]).toEqual([q, 400, 'VALIDATION_FAILED']);
    }
    for (const q of ['?foo=1', `?cursor=${forged}`, `?cursor=${noSuchDay}`, '?limit=101', '?status=SUCCEEDED', '?status=FAILED_FINAL', '?carrierCode=VNPOST', '?hasOpenRequest=yes', '?awaitingIndependentResolver=1']) {
      const r = await awaiting(tok.owner, q);
      expect([q, r.status, r.body.code]).toEqual([q, 400, 'VALIDATION_FAILED']);
    }
    // A well-formed cursor from nowhere is only a position: it is accepted and returns what lies after it.
    const later = Buffer.from(`2999-01-01T00:00:00.000000Z|${randomUUID()}`).toString('base64url');
    expect((await holds(tok.resolver, `?cursor=${later}`)).body).toEqual({ items: [], nextCursor: null });
    expect((await awaiting(tok.owner, `?cursor=${later}`)).body).toEqual({ items: [], nextCursor: null });
  });

  it('RQL-07 no personal data and no evidence: neither list carries the address, phone or recipient of an order, a hold reason, an event detail or a storage key; reading writes nothing', async () => {
    const s = await scenario();
    await report(s.orders.deposit);
    await manualRow('a', s.paid.id);
    const count = async () =>
      (await admin.query<{ n: string }>("SELECT (SELECT count(*) FROM audit_logs WHERE tenant_id = $1) + (SELECT count(*) FROM outbox_events WHERE tenant_id = $1) + (SELECT count(*) FROM order_hold_events WHERE tenant_id = $1) AS n", [world.a.id])).rows[0]!.n;
    const before = await count();
    const hl = await holds(tok.resolver, '?limit=100');
    const al = await awaiting(tok.owner, '?limit=100');
    expect([hl.status, al.status]).toEqual([200, 200]);
    noPii(hl.body);
    noPii(al.body);
    expect(JSON.stringify(hl.body)).not.toContain(REPORT_REASON);
    expect(JSON.stringify(hl.body)).not.toMatch(/GHN-LATE|detail|reason/);
    for (const i of hl.body.items as Record<string, unknown>[]) expect(Object.keys(i).sort()).toEqual(['caseNo', 'eventsInCase', 'holdId', 'lastEventAt', 'openedAt', 'orderId', 'resolvedAt', 'resolvedBy', 'state']);
    for (const i of al.body.items as Record<string, unknown>[])
      expect(Object.keys(i).sort()).toEqual(['awaitingIndependentResolver', 'batchId', 'carrierCode', 'clientOrderCode', 'createdAt', 'isSimulated', 'openRequest', 'orderId', 'resultId', 'source', 'status', 'uncertainAt', 'versionId']);
    expect(await count()).toBe(before);
  });
});
