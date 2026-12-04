import { randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { OutboxHandler, OutboxHandlers } from '../../src/modules/outbox/application/outbox-dispatcher.port';
import { InlineDispatcher, OutboxRelay } from '../../src/modules/outbox/infrastructure/outbox-relay';
import { TransactionRunner } from '../../src/shared/application/transaction';
import { assertTemporaryDatabase, auditChainOk, report, runTag } from '../support/concurrency';
import { approvedScenario } from '../support/flows';
import { adminPool, bearer, createHarness, login, type Harness } from '../support/harness';
import { createWorld } from '../support/world';

/**
 * K0b-dead as an independent state-transition test: no deadlock is produced. The handler of one real
 * `order.changed` event always throws a controlled error, and the InlineDispatcher runs with its default
 * retry settings (8 attempts, 15 s × attempts). Observed: the outbox row's transitions to `dead`, whether a
 * later pass picks it up, and the business data the never-executed handler leaves behind.
 * It does not run the worker.ts handler, BullMQ, or the dead-letter queue.
 */
describe('K0b-dead outbox state transitions to dead with a controlled failure', () => {
  let admin: pg.Pool;
  let h: Harness;
  const tag = runTag('k0dt');

  beforeAll(async () => {
    admin = adminPool();
    report('K0b-dead', { database: await assertTemporaryDatabase(admin), tag });
    h = await createHarness();
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  it('K0b-dead: pending → … → dead after 8 attempts, never claimed again', async () => {
    const world = await createWorld(admin, 'k0dt');
    const owner = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const staff = (await login(h, world.a.staff, world.a.slug)).accessToken;
    const socialId = ((await h.http().post('/social-accounts').set(bearer(owner)).send({ platform: 'MANUAL', externalId: `TEST-${randomUUID().slice(0, 8)}`, displayName: 'TEST page' })).body as { id: string }).id;
    const s = await approvedScenario(h, admin, { tenantId: world.a.id, owner, staff, socialAccountId: socialId });

    let calls = 0;
    let failing = '';
    const handlers = new Proxy({} as OutboxHandlers, {
      get: (): OutboxHandler => async (event) => {
        if (event.id !== failing) return;
        calls++;
        throw Object.assign(new Error('TEST controlled retryable failure'), { code: '40P01' });
      },
    });
    const tx = h.app.get(TransactionRunner);
    const relay = new OutboxRelay(tx, new InlineDispatcher(tx, handlers), { batchSize: 200 });
    for (let i = 0; i < 50; i++) if ((await relay.runOnce()).claimed === 0) break;

    const v = ((await h.http().get(`/orders/${s.orders.unpaid}`).set(bearer(owner))).body as { version: number }).version;
    expect((await h.http().patch(`/orders/${s.orders.unpaid}`).set(bearer(owner)).set('If-Match', `"${v}"`).send({ notes: 'TEST K0b-dead committed change' })).status).toBe(200);
    failing = (await admin.query<{ id: string }>("SELECT id FROM outbox_events WHERE tenant_id = $1 AND topic = 'order.changed' AND payload->>'orderId' = $2 AND status = 'pending' ORDER BY created_at DESC LIMIT 1", [world.a.id, s.orders.unpaid])).rows[0]!.id;

    const row = async () =>
      (
        await admin.query<{ status: string; attempts: number; last_error: string | null; available_at: Date; locked: boolean; processed: boolean; due_in_s: number }>(
          `SELECT status, attempts, last_error, available_at, locked_until IS NOT NULL AS locked, processed_at IS NOT NULL AS processed,
                  round(extract(epoch FROM available_at - now()))::int AS due_in_s
             FROM outbox_events WHERE id = $1`,
          [failing],
        )
      ).rows[0]!;
    const business = async () =>
      (
        await admin.query<{ status: string; invalidations: string; versions: string; is_current: boolean }>(
          `SELECT v.status,
                  (SELECT count(*) FROM approval_invalidations i JOIN approval_decisions d ON d.id = i.decision_id WHERE d.export_version_id = v.id)::text AS invalidations,
                  (SELECT count(*) FROM order_export_versions x WHERE x.batch_id = v.batch_id)::text AS versions,
                  (SELECT b.current_version_id = v.id FROM order_export_batches b WHERE b.id = v.batch_id) AS is_current
             FROM order_export_versions v WHERE v.id = $1`,
          [s.versionId],
        )
      ).rows[0]!;
    const queueAudits = async () => (await admin.query<{ action: string }>("SELECT DISTINCT action FROM audit_logs WHERE tenant_id = $1 AND action LIKE 'queue.%'", [world.a.id])).rows;
    const sleepUntilDue = async () => {
      const ms = (await row()).available_at.getTime() - Date.now();
      if (ms > 0) await new Promise((r) => setTimeout(r, ms + 750));
    };

    const start = { event: await row(), business: await business() };
    const transitions: unknown[] = [];
    for (let n = 1; n <= 8; n++) {
      await sleepUntilDue();
      const result = await relay.runOnce();
      const e = await row();
      transitions.push({ attempt: n, relay: result, status: e.status, attempts: e.attempts, dueInSeconds: e.due_in_s, locked: e.locked, lastError: e.last_error, handlerCalls: calls });
      expect(e.attempts).toBe(n);
      expect(e.status).toBe(n < 8 ? 'pending' : 'dead');
    }
    const atDead = { event: await row(), business: await business() };
    // Immediately, and again after the dead row's own available_at has passed.
    const passNow = await relay.runOnce();
    await sleepUntilDue();
    const passLater = await relay.runOnce();
    const afterLater = { event: await row(), business: await business(), handlerCalls: calls };
    const inv = { audit: await auditChainOk(admin, world.a.id) };
    report('K0b-dead', { start, transitions, atDead, passNow, passLater, afterLater, queueAudits: await queueAudits(), I: inv });
    expect(afterLater.event.status).toBe('dead');
    expect(afterLater.event.attempts).toBe(8);
    expect(calls).toBe(8);
    expect(inv.audit.ok).toBe(true);
  }, 900_000);
});
