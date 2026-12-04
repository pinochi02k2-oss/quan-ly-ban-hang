import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { MarkStaleVersions } from '../../src/modules/exports/application/versions';
import { UpdateOrder } from '../../src/modules/orders/application/use-cases';
import type { OutboxEvent, OutboxHandler, OutboxHandlers } from '../../src/modules/outbox/application/outbox-dispatcher.port';
import { InlineDispatcher, OutboxRelay } from '../../src/modules/outbox/infrastructure/outbox-relay';
import { CheckPostSubmissionChange } from '../../src/modules/shipping/application/tracking';
import { TransactionRunner } from '../../src/shared/application/transaction';
import { assertTemporaryDatabase, auditChainOk, authFor, report, runCycle, runTag, taggedHarness, type Session } from '../support/concurrency';
import { approvedScenario } from '../support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld } from '../support/world';

/**
 * K0b-dead: the order.changed consumer of K5a is aborted by 40P01 at every attempt, with the worker's
 * default inline retry settings (8 attempts, 15 s × attempts). Does the event end `dead`, and what state is
 * left? The handler is the copy of worker.ts used in k0.repro.ts (buildHandlers is not exported).
 */
describe('K0b-dead the outbox gives up after repeated 40P01', () => {
  let admin: pg.Pool;
  let h: Harness;
  let t1: Harness;
  let t2: Harness;
  const tag = runTag('k0d');

  beforeAll(async () => {
    admin = adminPool();
    report('K0b-dead', { database: await assertTemporaryDatabase(admin), tag });
    h = await createHarness();
    t1 = await taggedHarness(`${tag}-T1`);
    t2 = await taggedHarness(`${tag}-T2`);
  });
  afterAll(async () => {
    await t2?.close();
    await t1?.close();
    await h?.close();
    await admin?.end();
  });

  it('K0b-dead: 8 aborted attempts of the same event', async () => {
    const world = await createWorld(admin, 'k0d');
    const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const ownerAuth = await authFor(admin, world.a.id, world.a.owner);
    const socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `TEST-${randomUUID().slice(0, 8)}`, displayName: 'TEST page' })).body as { id: string }).id;
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });

    const noop: OutboxHandler = () => Promise.resolve();
    const handlersFor = (app: Harness, real: Set<string>): OutboxHandlers =>
      new Proxy({} as OutboxHandlers, {
        get: (_t, topic: string): OutboxHandler =>
          topic === 'order.changed'
            ? async (event: OutboxEvent) => {
                if (!real.has(event.id)) return;
                const actor = { tenantId: event.tenantId, userId: null };
                const orderId = (event.payload as { orderId: string }).orderId;
                await app.app.get(MarkStaleVersions).execute(actor, { orderId }, 'order changed');
                await app.app.get(CheckPostSubmissionChange).execute(actor, orderId);
              }
            : noop,
      });
    const relayOn = (app: Harness, real: Set<string>) => new OutboxRelay(app.app.get(TransactionRunner), new InlineDispatcher(app.app.get(TransactionRunner), handlersFor(app, real)), { batchSize: 200 });
    const relayNoop = relayOn(h, new Set());
    for (let i = 0; i < 50; i++) if ((await relayNoop.runOnce()).claimed === 0) break;

    const v = ((await h.http().get(`/orders/${s.orders.unpaid}`).set(bearer(owner))).body as { version: number }).version;
    expect((await h.http().patch(`/orders/${s.orders.unpaid}`).set(bearer(owner)).set('If-Match', `"${v}"`).send({ notes: 'TEST K0b-dead committed change' })).status).toBe(200);
    const e1 = (await admin.query<{ id: string }>("SELECT id FROM outbox_events WHERE tenant_id = $1 AND topic = 'order.changed' AND payload->>'orderId' = $2 AND status = 'pending' ORDER BY created_at DESC LIMIT 1", [world.a.id, s.orders.unpaid])).rows[0]!.id;
    const eventRow = async () => (await admin.query<{ status: string; attempts: number; last_error: string | null; available_at: Date }>('SELECT status, attempts, last_error, available_at FROM outbox_events WHERE id = $1', [e1])).rows[0]!;
    const versionState = async () =>
      (
        await admin.query<{ status: string; invalidations: string; versions: string }>(
          `SELECT v.status,
                  (SELECT count(*) FROM approval_invalidations i JOIN approval_decisions d ON d.id = i.decision_id WHERE d.export_version_id = v.id)::text AS invalidations,
                  (SELECT count(*) FROM order_export_versions x WHERE x.batch_id = v.batch_id)::text AS versions
             FROM order_export_versions v WHERE v.id = $1`,
          [s.versionId],
        )
      ).rows[0]!;
    const deadlocks = async () => Number((await admin.query<{ d: string }>('SELECT deadlocks::text AS d FROM pg_stat_database WHERE datname = current_database()')).rows[0]!.d);
    const orderO = s.orders.deposit;
    const lock = async (sess: Session) => {
      expect((await sess.query('SELECT order_id FROM order_payment_summaries WHERE order_id = $1 FOR UPDATE', [orderO])).rowCount).toBe(1);
    };

    const attempts: unknown[] = [];
    const d0 = await deadlocks();
    for (let n = 1; n <= 8; n++) {
      const e = await eventRow();
      if (e.status !== 'pending') break;
      const wait = e.available_at.getTime() - Date.now();
      if (wait > 0) await new Promise((r) => setTimeout(r, wait + 500));
      const vO = ((await h.http().get(`/orders/${orderO}`).set(bearer(owner))).body as { version: number }).version;
      const r = await runCycle(admin, tag, {
        tenantId: world.a.id,
        lock,
        first: { name: 'T2', run: () => t2.app.get(UpdateOrder).execute(ownerAuth, orderO, vO, { notes: `TEST K0b-dead ${n}` }) },
        second: { name: 'T1', run: () => relayOn(t1, new Set([e1])).runOnce() },
      });
      attempts.push({ n, t1Waited: r.secondWait.query.slice(0, 40), auditHeldByT1: r.auditBeforeRelease.some((x) => x.app === `${tag}-T1` && x.granted), event: await eventRow(), version: await versionState() });
    }
    const d1 = await deadlocks();
    const atEnd = { event: await eventRow(), version: await versionState() };
    // Does any later relay pass pick the event up again?
    const later = await relayOn(h, new Set([e1])).runOnce();
    const afterLaterPass = { relay: later, event: await eventRow(), version: await versionState() };
    const inv = { audit: await auditChainOk(admin, world.a.id) };
    report('K0b-dead', { attempts, pgStatDeadlocks: { before: d0, after: d1 }, atEnd, afterLaterPass, I: inv });
    expect(inv.audit.ok).toBe(true);
  }, 900_000);
});
