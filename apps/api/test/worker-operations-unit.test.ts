import type { INestApplicationContext } from '@nestjs/common';
import type { Queue } from 'bullmq';
import { describe, expect, it } from 'vitest';
import { failureText, Refusal } from '../src/cli/failure-text';
import { lookupsThenHealth } from '../src/cli/lookups-loop';
import type { OutboxEvent } from '../src/modules/outbox/application/outbox-dispatcher.port';
import { BullmqDispatcher } from '../src/modules/outbox/infrastructure/bullmq';
import { publishedJobId } from '../src/modules/outbox/infrastructure/job-id';
import { storedErrorText } from '../src/modules/outbox/infrastructure/outbox-store';
import { storedSummary } from '../src/modules/outbox/infrastructure/pg-outbox-operations';
import { TOPIC_PERMISSIONS } from '../src/modules/worker-operations/application/topic-permissions';
import { conflict, forbidden } from '../src/shared/application/errors';
import { TransactionRunner, type Tx } from '../src/shared/application/transaction';
import type { WorkerHealth } from '../src/shared/application/worker-health';
import { isPermission } from '../src/shared/domain/permissions';
import { startHealthReports } from '../src/worker-health';
import { buildHandlers } from '../src/worker-handlers';
import { captureJobLogs, expectFields, HEALTH_LINE, JOB_FIELDS } from './support/worker-logs';

/** ADR-022 WO-5, F-9 second part and the health report (11.H.2b), without a database or Redis. */
const PHONE = '0987123654';
const HEALTH: WorkerHealth = { deadEvents: 1, stuckEvents: 2, reclaimedEvents: 3, oldestWaitingSeconds: 4, lookupsLate: 5, unknownOver1h: 6, unknownOver25h: 7, requestingExpired: 8 };
const E1 = '22222222-2222-4222-8222-222222222222';
const T1 = '11111111-1111-4111-8111-111111111111';

describe('replay: the permission of each topic', () => {
  it('the table names exactly the topics of the worker, and only permissions that exist and write', () => {
    const handled = Object.keys(buildHandlers({} as INestApplicationContext));
    expect(Object.keys(TOPIC_PERMISSIONS).sort()).toEqual(handled.sort());
    for (const p of Object.values(TOPIC_PERMISSIONS)) {
      expect(isPermission(p), p).toBe(true);
      expect(p).not.toMatch(/read/);
    }
    expect(TOPIC_PERMISSIONS['carrier.submit_item']).toBe('shipments.dispatch'); // fixed by the ADR
  });
});

describe('the commands print no raw error', () => {
  it('fixed words for a refusal, class and code for everything else', () => {
    expect(failureText(new Refusal('fixed words'))).toBe('fixed words');
    expect(failureText(conflict('EVENT_NOT_DEAD', { note: PHONE }))).toMatch(/^EVENT_NOT_DEAD: [^{]+$/);
    expect(failureText(forbidden('FORBIDDEN', { missing: ['orders.manage'] }))).toMatch(/^FORBIDDEN: .*orders\.manage$/);
    for (const err of [new Error(`khách ${PHONE}`), conflict('OTHER', { note: PHONE }), PHONE]) {
      expect(failureText(err)).not.toContain(PHONE);
      expect(Object.keys(JSON.parse(failureText(err)) as object)).toEqual(['errorClass', 'errorCode']);
    }
  });
});

describe('stored error text (D-5)', () => {
  it('class and code come first and are read back; an older text has none', () => {
    const text = storedErrorText(conflict('ORDER_NOT_DRAFT'));
    expect(text).toBe('[AppError:ORDER_NOT_DRAFT] ORDER_NOT_DRAFT');
    expect(storedSummary(text)).toEqual({ errorClass: 'AppError', errorCode: 'ORDER_NOT_DRAFT' });
    expect(storedErrorText(new Error(`gọi ${PHONE}`))).toBe('[Error:UNCLASSIFIED] gọi [SĐT]');
    for (const old of [null, 'carrier down', '[SĐT] không nghe', '[Error] x', `[Error:${PHONE} a] x`]) expect(storedSummary(old)).toEqual({ errorClass: 'UNKNOWN', errorCode: 'UNKNOWN' });
  });
});

describe('F-9, second part: publishing again (WRK-27, with a stub queue)', async () => {
  const logs = await captureJobLogs();
  const setup = (state: string | Error, opts: { failedReason?: string; rowChanges?: boolean } = {}) => {
    logs.clear();
    const seen = { added: [] as { queue: string; id?: string; data: Record<string, unknown> }[], asked: [] as string[], dead: [] as unknown[][] };
    class Runner extends TransactionRunner {
      private readonly tx = {
        query: (text: string, params: unknown[]) => {
          if (text.includes('outbox_dead')) seen.dead.push(params);
          return Promise.resolve({ rows: [{ changed: opts.rowChanges ?? true }], rowCount: 1 });
        },
      } as unknown as Tx;
      inTenant = <T>(_s: unknown, fn: (tx: Tx) => Promise<T>) => fn(this.tx);
      withoutTenant = <T>(fn: (tx: Tx) => Promise<T>) => fn(this.tx);
    }
    class Stubbed extends BullmqDispatcher {
      override queue(name: string): Queue {
        return {
          add: (_t: string, data: Record<string, unknown>, o: { jobId?: string }) => Promise.resolve(void seen.added.push({ queue: name, id: o.jobId, data })),
          getJob: (id: string) => {
            seen.asked.push(id);
            if (state instanceof Error) return Promise.reject(state);
            return Promise.resolve({ id, name: 'test.topic', data: seen.added[0]!.data, opts: { attempts: 5 }, attemptsMade: 5, timestamp: 1, processedOn: 2, finishedOn: 3, failedReason: opts.failedReason, getState: () => Promise.resolve(state) });
          },
        } as unknown as Queue;
      }
    }
    return { seen, d: new Stubbed({ connection: {}, log: logs.log }, new Runner(), () => 'events') };
  };
  const event = (over: Partial<OutboxEvent> = {}): OutboxEvent => ({ id: E1, tenantId: 't-1', topic: 'test.topic', payload: {}, attempts: 2, traceId: T1, replay: 0, ...over });

  it('a job that failed for good: the row is marked dead, one job.dead line, one copy', async () => {
    const { seen, d } = setup('failed', { failedReason: 'DatabaseError:23505' });
    await d.dispatch(event());
    expect(seen.dead).toEqual([[E1, expect.stringMatching(/^\[DatabaseError:23505\] /), 0]]);
    expect(seen.added.map((a) => [a.queue, a.id])).toEqual([['events', E1], ['events-dlq', E1]]);
    expect(seen.added[1]!.data).toMatchObject({ eventId: E1, errorClass: 'DatabaseError', errorCode: '23505' });
    expect(logs.lines()).toHaveLength(1);
    expectFields(logs.lines()[0], JOB_FIELDS['job.dead']!);
    expect(logs.lines()[0]).toMatchObject({ event: 'job.dead', jobId: E1, traceId: T1, errorCode: '23505' });
  });

  it('after a replay only the job of the current number is asked, and the row is marked for that number', async () => {
    const { seen, d } = setup('failed', { failedReason: 'job stalled more than allowable limit' });
    await d.dispatch(event({ replay: 2 }));
    expect(publishedJobId({ id: E1, replay: 2 })).toBe(`${E1}-r2`);
    expect(seen.asked).toEqual([`${E1}-r2`]);
    expect(seen.added[0]!.data).toMatchObject({ replay: 2, traceId: T1 });
    expect(seen.dead).toEqual([[E1, expect.stringMatching(/^\[Error:UNCLASSIFIED\] /), 2]]);
  });

  it('a first publish asks nothing; a waiting or running job is left alone', async () => {
    const first = setup('failed');
    await first.d.dispatch(event({ attempts: 1 }));
    expect([first.seen.asked, first.seen.dead]).toEqual([[], []]);
    for (const state of ['waiting', 'active', 'delayed', 'completed', 'unknown']) {
      const { seen, d } = setup(state);
      await d.dispatch(event());
      expect([seen.dead, seen.added.length, logs.lines()], state).toEqual([[], 1, []]);
    }
  });

  it('a row that is already dead, done or replayed again: no line and no copy', async () => {
    const { seen, d } = setup('failed', { rowChanges: false });
    await d.dispatch(event());
    expect([seen.added.length, logs.lines()]).toEqual([1, []]);
  });

  it('an error while reading the state is one clean line and does not fail the publish', async () => {
    const { seen, d } = setup(new Error(`redis ${PHONE}`));
    await d.dispatch(event());
    expect(seen.dead).toEqual([]);
    expect(logs.lines().map((l) => l.event)).toEqual(['worker.error']);
    expect(logs.text()).not.toContain(PHONE);
  });
});

describe('health report (WRK-22, without a database)', async () => {
  const logs = await captureJobLogs();
  const until = async (cond: () => boolean) => {
    for (let i = 0; i < 200 && !cond(); i++) await new Promise((r) => setTimeout(r, 5));
    expect(cond()).toBe(true);
  };

  it('the worker writes exactly the listed fields, whatever the source returns', async () => {
    logs.clear();
    const stop = startHealthReports(() => Promise.resolve({ ...HEALTH, tenantId: 't-1' } as WorkerHealth), logs.log, 60_000);
    await until(() => logs.lines().length === 1);
    await stop();
    expectFields(logs.lines()[0], HEALTH_LINE);
    expect(logs.lines()[0]).toMatchObject({ event: 'worker.health', ...HEALTH });
  });

  it('an error is one worker.error line and the next run still happens; a slow run is not doubled', async () => {
    logs.clear();
    let runs = 0;
    let open = 0;
    let most = 0;
    const read = async () => {
      runs++;
      most = Math.max(most, ++open);
      await new Promise((r) => setTimeout(r, 25));
      open--;
      if (runs === 1) throw new Error(PHONE);
      return HEALTH;
    };
    const stop = startHealthReports(read, logs.log, 5);
    await until(() => logs.lines('worker.health').length >= 2);
    await stop();
    expect(open).toBe(0); // stopping waits for the run that is going on
    expect(most).toBe(1);
    expect(logs.lines('worker.error')).toHaveLength(1);
    expect(logs.lines('worker.error')[0]).toMatchObject({ queue: 'health', errorCode: 'UNCLASSIFIED' });
    expect(logs.text()).not.toContain(PHONE);
  });

  it('the lookup command prints it after the shops, also when a shop failed; its own error changes nothing', async () => {
    const run = async (health: () => Promise<WorkerHealth>) => {
      const out: string[] = [];
      const err: string[] = [];
      const lookups = { execute: (a: { tenantId: string }) => (a.tenantId === 't-1' ? Promise.reject(new Error(PHONE)) : Promise.resolve({ claimed: 0, outcomes: {}, versionsSubmitted: 0 })) };
      const failed = await lookupsThenHealth(['t-1', 't-2'], lookups, health, { log: (l) => out.push(l), error: (l) => err.push(l) });
      expect([...out, ...err].join()).not.toContain(PHONE);
      return { failed, out: out.map((l) => JSON.parse(l) as Record<string, unknown>), err: err.map((l) => JSON.parse(l) as Record<string, unknown>) };
    };
    const ok = await run(() => Promise.resolve(HEALTH));
    expect([ok.failed, ok.out.at(-1), ok.err.length]).toEqual([1, { event: 'worker.health', ...HEALTH }, 1]);
    const broken = await run(() => Promise.reject(new Error(PHONE)));
    expect([broken.failed, broken.out.length, broken.err.at(-1)]).toEqual([1, 1, { event: 'worker.error', queue: 'health', errorClass: 'Error', errorCode: 'UNCLASSIFIED' }]);
  });
});
