import type { INestApplicationContext } from '@nestjs/common';
import { randomBytes } from 'node:crypto';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig, type AppConfig } from '../src/config';
import { BullmqDispatcher, QUEUES } from '../src/modules/outbox/infrastructure/bullmq';
import { API_POOL_MAX, Db } from '../src/shared/infrastructure/db/db';
import { TransactionRunner } from '../src/shared/application/transaction';
import { buildHandlers } from '../src/worker-handlers';
import { checkBudget, checkQueues, checkRoutes, JOBS_AT_ONCE, routeOf, TOPIC_ROUTES } from '../src/worker-queues';

/** WRK-10 and WRK-11 (ADR-022 WO-3 points 2 and 3, 11.H.4), without a database or Redis. */
const random = () => randomBytes(32).toString('base64');
const ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
  JWT_SECRET: random(),
  TOTP_ENCRYPTION_KEY: random(),
  PII_ENCRYPTION_KEY: random(),
  PII_HMAC_KEY: random(),
  CREDENTIAL_ENCRYPTION_KEY: random(),
};
const handlers = buildHandlers({} as INestApplicationContext);
const without = (topic: string) => Object.fromEntries(Object.entries(TOPIC_ROUTES).filter(([t]) => t !== topic));

describe('WRK-10 the connection budget', () => {
  it('twelve jobs at once and two spare connections fit a pool of 14, not one of 13', () => {
    expect(JOBS_AT_ONCE).toEqual({ events: 5, 'carrier-submit': 2, reconciliation: 1, excel: 1, tracking: 1, followup: 1, retention: 1, consolidation: 1, ai: 1, notifications: 1 });
    expect(checkBudget(14)).toEqual({ jobs: 12, spare: 2, pool: 14 });
    expect(checkBudget(20)).toEqual({ jobs: 12, spare: 2, pool: 20 });
    for (const pool of [13, 10, 1]) expect(() => checkBudget(pool), String(pool)).toThrow(`12 jobs at once and 2 spare connections need a pool of 14; WORKER_DATABASE_POOL_MAX is ${pool}`);
  });

  it('counts a queue once it has a topic, and once only', () => {
    expect(() => checkBudget(14, { ...TOPIC_ROUTES, 'ai.review_decided': 'ai' })).toThrow('13 jobs at once');
    expect(checkBudget(15, { ...TOPIC_ROUTES, 'ai.review_decided': 'ai', 'message.sent': 'ai' }).jobs).toBe(13);
    expect(checkBudget(14, TOPIC_ROUTES, { ...JOBS_AT_ONCE, ai: 50 }).jobs).toBe(12); // no topic: outside the budget
  });

  it('the setting is 14 by default and refuses everything but whole numbers from 1 to 100', () => {
    expect(loadConfig(ENV).WORKER_DATABASE_POOL_MAX).toBe(14);
    for (const [text, n] of [['1', 1], ['20', 20], ['100', 100]] as const) expect(loadConfig({ ...ENV, WORKER_DATABASE_POOL_MAX: text }).WORKER_DATABASE_POOL_MAX).toBe(n);
    for (const v of ['', ' ', 'many', '0', '-1', '1.5', '101', '140', 'NaN', 'Infinity']) expect(() => loadConfig({ ...ENV, WORKER_DATABASE_POOL_MAX: v }), v).toThrow(/WORKER_DATABASE_POOL_MAX/);
  });

  it('the pool has the size it is given, and 10 without one, whatever the setting says', () => {
    const config: AppConfig = { ...loadConfig(ENV), WORKER_DATABASE_POOL_MAX: 33 };
    expect(API_POOL_MAX).toBe(10);
    expect(new Db(config).pool.options.max).toBe(10);
    expect(new Db(config, 14).pool.options.max).toBe(14);
  });
});

describe('WRK-11 the route table', () => {
  it('names exactly the topics of the worker, and sends seven of them away from events', () => {
    expect(Object.keys(TOPIC_ROUTES).sort()).toEqual(Object.keys(handlers).sort());
    expect(Object.fromEntries(Object.entries(TOPIC_ROUTES).filter(([, q]) => q !== 'events'))).toEqual({
      'carrier.submit_item': 'carrier-submit',
      'carrier.lookups_due': 'reconciliation',
      'export.version_generated': 'excel',
      'tracking.poll': 'tracking',
      'followup.tick': 'followup',
      'privacy.retention': 'retention',
      'shipping.cod_sweep': 'retention',
      'audit.anchor': 'retention',
    });
    expect(Object.keys(JOBS_AT_ONCE).sort()).toEqual([...QUEUES].sort());
    for (const [queue, n] of Object.entries(JOBS_AT_ONCE)) expect(Number.isInteger(n) && n >= 1, queue).toBe(true);
    expect(() => checkRoutes(handlers)).not.toThrow();
  });

  it('refuses a handler without a route, a route without a handler and an unknown queue, by name', () => {
    expect(() => checkRoutes(handlers, without('order.created'))).toThrow('no route: order.created');
    expect(() => checkRoutes({ ...handlers, 'test.new': () => Promise.resolve() })).toThrow('no route: test.new');
    expect(() => checkRoutes(handlers, { ...TOPIC_ROUTES, 'test.gone': 'events' })).toThrow('no handler: test.gone');
    expect(() => checkRoutes(handlers, { ...TOPIC_ROUTES, 'tracking.poll': 'trackin' })).toThrow('unknown queue: tracking.poll → trackin');
    // Names that every object has are neither a route nor a queue.
    expect(() => checkRoutes({ ...handlers, toString: () => Promise.resolve() })).toThrow('no route: toString');
    expect(() => checkRoutes(handlers, { ...TOPIC_ROUTES, 'tracking.poll': 'constructor' })).toThrow('unknown queue: tracking.poll → constructor');
    expect(routeOf('constructor')).toBeUndefined();
  });

  it('the check of the worker covers both tables', () => {
    expect(checkQueues(handlers, 14)).toEqual({ jobs: 12, spare: 2, pool: 14 });
    expect(() => checkQueues(handlers, 13)).toThrow('need a pool of 14');
    expect(() => checkQueues({ ...handlers, 'test.new': () => Promise.resolve() }, 14)).toThrow('no route: test.new');
  });

  it('the dispatcher uses the lookup it is given and refuses a topic without a route before it opens a queue', async () => {
    class NoDatabase extends TransactionRunner {
      inTenant = () => Promise.reject(new Error('no database'));
      withoutTenant = () => Promise.reject(new Error('no database'));
    }
    const added: string[] = [];
    const d = new BullmqDispatcher({ connection: {} }, new NoDatabase(), routeOf);
    const queue = vi.spyOn(d, 'queue').mockImplementation((name) => ({ add: () => Promise.resolve(void added.push(name)) }) as never);
    const event = (topic: string) => ({ id: 'e-1', tenantId: 't-1', topic, payload: {}, attempts: 1 });
    for (const topic of ['carrier.submit_item', 'order.created', 'carrier.lookups_due']) await d.dispatch(event(topic));
    expect(added).toEqual(['carrier-submit', 'events', 'reconciliation']);
    queue.mockClear();
    for (const topic of ['test.unknown', 'toString']) await expect(d.dispatch(event(topic))).rejects.toMatchObject({ summary: { errorClass: 'Error', errorCode: 'NO_ROUTE' } });
    expect(queue).not.toHaveBeenCalled();
  });
});
