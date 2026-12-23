import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { PgAuditLog } from '../src/modules/audit/infrastructure/pg-audit-log';
import type { OutboxHandler } from '../src/modules/outbox/application/outbox-dispatcher.port';
import { InlineDispatcher, OutboxRelay } from '../src/modules/outbox/infrastructure/outbox-relay';
import { PgOutbox } from '../src/modules/outbox/infrastructure/pg-outbox';
import { runInTrace } from '../src/shared/application/trace-context';
import { Db } from '../src/shared/infrastructure/db/db';
import { buildHandlers } from '../src/worker-handlers';
import { bearer, createHarness, login, type Harness } from './support/harness';
import { createIsolatedDatabase, type IsolatedDatabase } from './support/isolated-database';
import { captureJobLogs } from './support/worker-logs';
import { createWorld, type World } from './support/world';

/** WRK-05 to WRK-07 of ADR-022 (11.H.2a). A database of its own, because outbox_claim() takes the events of any tenant. */
const UUID = /^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/;

describe('one trace id from the request to the audit log', () => {
  let isolated: IsolatedDatabase | undefined;
  let admin: pg.Pool;
  let h: Harness;
  let db: Db;
  let world: World;
  let logs: Awaited<ReturnType<typeof captureJobLogs>>;
  let owner: string;
  const audit = new PgAuditLog();
  const outbox = new PgOutbox();

  interface AuditRow {
    seq: string;
    action: string;
    entity_id: string | null;
    data: Record<string, unknown> & { _trace?: { id: string; eventId: string | null } };
  }
  interface EventRow {
    id: string;
    topic: string;
    trace_id: string | null;
    status: string;
  }
  const audits = async (tenantId: string, after = 0) => (await admin.query<AuditRow>('SELECT seq, action, entity_id, data FROM audit_logs WHERE tenant_id = $1 AND seq > $2 ORDER BY seq', [tenantId, after])).rows;
  const events = async (tenantId: string) => (await admin.query<EventRow>('SELECT id, topic, trace_id, status FROM outbox_events WHERE tenant_id = $1 ORDER BY created_at', [tenantId])).rows;
  const chainOk = async (tenantId: string) => (await admin.query<{ ok: boolean }>('SELECT ok FROM audit_verify_chain($1)', [tenantId])).rows[0]?.ok;
  const drain = async (relay: OutboxRelay) => {
    while ((await relay.runOnce()).claimed > 0);
  };
  const post = (path: string, body: object = {}) => h.http().post(path).set(bearer(owner)).set('Idempotency-Key', randomUUID()).send(body);

  beforeAll(async () => {
    isolated = await createIsolatedDatabase('trace');
    admin = new pg.Pool({ connectionString: isolated.adminUrl, max: 4 });
    world = await createWorld(admin, 'trc');
    h = await createHarness({ databaseUrl: isolated.appUrl });
    db = h.app.get(Db);
    logs = await captureJobLogs();
    owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
    await isolated?.drop();
  });

  it('WRK-05 / WRK-06 a request, its event, the job, its log line and every later audit row share one server-made id; the client’s id is stored nowhere', async () => {
    const phone = '0987123654';
    const social = (await post('/social-accounts', { platform: 'MANUAL', externalId: `m-${randomUUID().slice(0, 8)}`, displayName: 'Bán tay' })).body as { id: string };
    const live = ((await post('/livestreams', { socialAccountId: social.id, title: 'Live' })).body as { id: string }).id;
    expect((await post(`/livestreams/${live}/start`)).status).toBeLessThan(300);
    const before = Number((await audits(world.a.id)).at(-1)!.seq);

    const ended = await post(`/livestreams/${live}/end`).set('X-Request-Id', phone);
    expect(ended.status, JSON.stringify(ended.body)).toBeLessThan(300);
    expect(ended.headers['x-request-id']).toBe(phone); // echoed, as today
    const own = (await audits(world.a.id, before)).find((a) => a.action === 'live.ended')!;
    const trace = own.data._trace!;
    expect(trace).toEqual({ id: expect.stringMatching(UUID), eventId: null });
    const event = (await events(world.a.id)).find((e) => e.topic === 'livestream.ended')!;
    expect(event.trace_id).toBe(trace.id);

    await drain(new OutboxRelay(db, new InlineDispatcher(db, buildHandlers(h.app), { maxAttempts: 1, backoffSeconds: 0 }, logs.log), { log: logs.log }));
    expect(logs.lines().filter((l) => l.event !== 'job.completed')).toEqual([]);
    expect(logs.lines('job.completed').find((l) => l.eventId === event.id)).toMatchObject({ traceId: trace.id });
    const consolidated = (await audits(world.a.id, before)).find((a) => a.action === 'live.consolidated')!;
    expect(consolidated.data._trace).toEqual({ id: trace.id, eventId: event.id });
    // The chain goes on: an event made by a handler keeps the trace of the request, not a new one.
    expect((await events(world.a.id)).find((e) => e.topic === 'consolidation.completed')!.trace_id).toBe(trace.id);

    // Two requests never share an id.
    const ids = (await audits(world.a.id)).filter((a) => ['live.created', 'live.started', 'live.ended'].includes(a.action)).map((a) => a.data._trace?.id);
    expect(ids.length).toBeGreaterThanOrEqual(2);
    expect(new Set(ids).size).toBe(ids.length);
    const stored = await admin.query<{ n: number }>(
      `SELECT ((SELECT count(*) FROM audit_logs a WHERE a::text LIKE $1) + (SELECT count(*) FROM outbox_events o WHERE o::text LIKE $1))::int AS n`,
      [`%${phone}%`],
    );
    expect(stored.rows[0]!.n).toBe(0);
    expect(await chainOk(world.a.id)).toBe(true);
  });

  it('WRK-07 two jobs at once never exchange ids; an event without a trace uses its own id; nothing stays on the connection', async () => {
    const T = randomUUID();
    const enqueue = () => db.inTenant({ tenantId: world.b.id }, (t) => outbox.enqueue(t, world.b.id, 'test.trace', {}));
    const traced = await runInTrace({ traceId: T, eventId: null }, enqueue);
    const plain = await enqueue();
    expect((await events(world.b.id)).map((e) => [e.id, e.trace_id])).toEqual(expect.arrayContaining([[traced, T], [plain, null]]));
    await runInTrace({ traceId: T, eventId: null }, () => db.inTenant({ tenantId: world.b.id }, (t) => outbox.enqueueAll(t, world.b.id, 'test.trace_many', [{ n: 1 }, { n: 2 }])));
    expect((await events(world.b.id)).filter((e) => e.topic === 'test.trace_many').map((e) => e.trace_id)).toEqual([T, T]); // events enqueued together

    let arrived = 0;
    let open!: () => void;
    const both = new Promise<void>((r) => (open = r));
    const handler: OutboxHandler = (e) =>
      db.inTenant({ tenantId: e.tenantId }, async (t) => {
        if (++arrived === 2) open();
        await both; // both transactions are open, with their settings made; no row yet, because the audit chain takes a lock per shop
        await audit.record(t, { tenantId: e.tenantId, actorUserId: null, action: 'test.traced', entityType: 'outbox_event', entityId: e.id, data: { step: 1 } });
        await outbox.enqueue(t, e.tenantId, 'test.trace_child', { parent: e.id });
      });
    const d = new InlineDispatcher(db, { 'test.trace': handler, 'test.trace_child': () => Promise.resolve() }, { maxAttempts: 1, backoffSeconds: 0 }, logs.log);
    const claimed = (await admin.query<{ id: string; tenantId: string; topic: string; attempts: number; traceId: string | null }>(
      `UPDATE outbox_events SET status = 'processing', attempts = 1, locked_until = now() + interval '10 min' WHERE id = ANY($1)
       RETURNING id, tenant_id AS "tenantId", topic, attempts, trace_id AS "traceId"`,
      [[traced, plain]],
    )).rows;
    await Promise.all(claimed.map((e) => d.dispatch({ ...e, payload: {} })));

    const rows = (await audits(world.b.id)).filter((a) => a.action === 'test.traced');
    expect(Object.fromEntries(rows.map((r) => [r.entity_id, r.data]))).toEqual({
      [traced]: { step: 1, _trace: { id: T, eventId: traced } },
      [plain]: { step: 1, _trace: { id: plain, eventId: plain } },
    });
    const children = await admin.query<{ parent: string; trace_id: string }>("SELECT payload->>'parent' AS parent, trace_id FROM outbox_events WHERE topic = 'test.trace_child'");
    expect(Object.fromEntries(children.rows.map((c) => [c.parent, c.trace_id]))).toEqual({ [traced]: T, [plain]: plain });

    // Read on the raw connections, because every inTenant() sets both values again and would hide one that stayed.
    const left = await Promise.all(Array.from({ length: 4 }, () => db.pool.query<{ t: string | null; e: string | null }>("SELECT nullif(current_setting('app.trace_id', true), '') AS t, nullif(current_setting('app.trace_event_id', true), '') AS e")));
    expect(left.map((r) => r.rows[0])).toEqual(Array(4).fill({ t: null, e: null }));

    // Outside any request or job: no key, whatever the connection was used for before; a caller cannot write one itself.
    for (let i = 0; i < 12; i++)
      await db.inTenant({ tenantId: world.b.id }, (t) =>
        audit.record(t, { tenantId: world.b.id, actorUserId: null, action: 'test.untraced', entityType: 'test', data: { i, _trace: { id: 'mine' } } }),
      );
    expect((await audits(world.b.id)).filter((a) => a.action === 'test.untraced').map((a) => a.data)).toEqual(Array.from({ length: 12 }, (_, i) => ({ i })));
    expect(await chainOk(world.b.id)).toBe(true);
  });
});
