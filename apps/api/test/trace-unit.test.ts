import type { PoolClient } from 'pg';
import { describe, expect, it } from 'vitest';
import type { AppConfig } from '../src/config';
import { traceIdInJob } from '../src/modules/outbox/infrastructure/bullmq';
import { InlineDispatcher } from '../src/modules/outbox/infrastructure/outbox-relay';
import type { OutboxEvent } from '../src/modules/outbox/application/outbox-dispatcher.port';
import { currentTrace, runInTrace, type Trace } from '../src/shared/application/trace-context';
import { TransactionRunner, type Tx } from '../src/shared/application/transaction';
import { Db } from '../src/shared/infrastructure/db/db';

/** ADR-022 WO-2 (11.H.2a) without a database: the context, the settings of a transaction, and the trace of a job. */
const T1 = '11111111-1111-4111-8111-111111111111';
const E1 = '22222222-2222-4222-8222-222222222222';
const E2 = '33333333-3333-4333-8333-333333333333';
const tick = () => new Promise((r) => setTimeout(r, 1));

describe('trace context', () => {
  it('follows the asynchronous calls of its own work only, and ends with it', async () => {
    const seen: (Trace | undefined)[] = [];
    const work = (trace: Trace) =>
      runInTrace(trace, async () => {
        await tick();
        seen.push(currentTrace());
      });
    await Promise.all([work({ traceId: T1, eventId: null }), work({ traceId: E2, eventId: E2 })]);
    expect(seen).toEqual([
      { traceId: T1, eventId: null },
      { traceId: E2, eventId: E2 },
    ]);
    expect(currentTrace()).toBeUndefined();
  });

  it('every shop transaction sets both trace settings, also when there is no trace (then they are empty)', async () => {
    const db = new Db({ DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none' } as AppConfig);
    const settings: unknown[] = [];
    const client = {
      on: () => undefined,
      removeListener: () => undefined,
      release: () => undefined,
      query: (text: string, params?: unknown[]) => {
        if (text.includes('set_config')) settings.push([...text.matchAll(/set_config\('([^']+)', \$\d, true\)/g)].map((m, i) => [m[1], params?.[i]]));
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
    } as unknown as PoolClient;
    db.pool.connect = (() => Promise.resolve(client)) as unknown as typeof db.pool.connect;
    const run = () => db.inTenant({ tenantId: 't-1' }, () => Promise.resolve());
    await runInTrace({ traceId: T1, eventId: E1 }, run);
    await runInTrace({ traceId: T1, eventId: null }, run);
    await run();
    const of = (trace: string, event: string) => [
      ['app.tenant_id', 't-1'],
      ['app.user_id', ''],
      ['app.trace_id', trace],
      ['app.trace_event_id', event],
    ];
    expect(settings).toEqual([of(T1, E1), of(T1, ''), of('', '')]);
    await db.onModuleDestroy();
  });
});

describe('trace of a job', () => {
  const event = (over: Partial<OutboxEvent>): OutboxEvent => ({ id: E1, tenantId: 't-1', topic: 'test.trace', payload: {}, attempts: 1, traceId: null, ...over });
  class Runner extends TransactionRunner {
    readonly completed: (Trace | undefined)[] = [];
    private readonly tx = {
      query: () => {
        this.completed.push(currentTrace());
        return Promise.resolve({ rows: [], rowCount: 0 });
      },
    } as unknown as Tx;
    inTenant = <T>(_s: unknown, fn: (tx: Tx) => Promise<T>) => fn(this.tx);
    withoutTenant = <T>(fn: (tx: Tx) => Promise<T>) => fn(this.tx);
  }

  it('WRK-07 (inline) the handler and the completion run in the trace of the event; an event without one uses its own id', async () => {
    const seen: (Trace | undefined)[] = [];
    const tx = new Runner();
    const d = new InlineDispatcher(tx, {
      'test.trace': async () => {
        await tick();
        seen.push(currentTrace());
      },
    });
    await Promise.all([d.dispatch(event({ traceId: T1 })), d.dispatch(event({ id: E2 }))]);
    const expected = [
      { traceId: T1, eventId: E1 },
      { traceId: E2, eventId: E2 },
    ];
    expect(seen).toEqual(expected);
    expect(tx.completed).toEqual(expected);
    expect(currentTrace()).toBeUndefined();
  });

  it('a job from an older relay, or with a malformed trace, counts as none and is still handled', () => {
    const data = { eventId: E1, tenantId: 't-1', topic: 'test.trace', payload: {} };
    expect(traceIdInJob({ ...data, traceId: T1 })).toBe(T1);
    for (const traceId of [undefined, null, '0987123654', 7]) expect(traceIdInJob({ ...data, traceId })).toBe(E1);
    expect(traceIdInJob({ nothing: true })).toBeNull();
  });
});
