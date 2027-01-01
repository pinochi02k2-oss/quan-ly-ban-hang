import { inspect } from 'node:util';
import { DelayedError, UnrecoverableError, WaitingChildrenError, WaitingError, Worker } from 'bullmq';
import pg from 'pg';
import { beforeEach, describe, expect, it } from 'vitest';
import { runLookups } from '../src/cli/lookups-loop';
import { recheckVersions, tenantArg } from '../src/cli/shops-loop';
import { OutboxDispatcher, type OutboxEvent } from '../src/modules/outbox/application/outbox-dispatcher.port';
import { JobFailure } from '../src/modules/outbox/infrastructure/bullmq';
import { InlineDispatcher, OutboxRelay, relayTurn } from '../src/modules/outbox/infrastructure/outbox-relay';
import { conflict } from '../src/shared/application/errors';
import { TransactionRunner, type Tx } from '../src/shared/application/transaction';
import { describeError, jobFailed, workerError, type JobIds } from '../src/shared/infrastructure/observability/job-log';
import { captureJobLogs, expectFields, JOB_FIELDS } from './support/worker-logs';

/** WRK-01 (inline half) and WRK-24 of ADR-022: the real logger, with a transaction runner that only records its queries. */
const PHONE = '0987123654';
const EMAIL = 'khuyet@example.com';
const ADDRESS = '12 Lê Lợi';
const SECRET = `gọi ${PHONE}, ${EMAIL}, ${ADDRESS}`;

class FakeRunner extends TransactionRunner {
  readonly queries: { text: string; params: unknown[] }[] = [];
  tenantTransactions = 0;
  constructor(private readonly answer: (text: string, params: unknown[]) => Record<string, unknown>[]) {
    super();
  }
  private get tx(): Tx {
    return {
      query: (text: string, params: unknown[]) => {
        this.queries.push({ text, params });
        const rows = this.answer(text, params);
        return Promise.resolve({ rows, rowCount: rows.length });
      },
    } as unknown as Tx;
  }
  inTenant<T>(_scope: unknown, fn: (tx: Tx) => Promise<T>): Promise<T> {
    this.tenantTransactions++;
    return fn(this.tx);
  }
  withoutTenant<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    return fn(this.tx);
  }
}

const databaseError = () => Object.assign(new pg.DatabaseError(SECRET, 1, 'error'), { code: '40P01', detail: SECRET, where: SECRET });
const event = (over: Partial<OutboxEvent> = {}): OutboxEvent => ({ id: 'e-1', tenantId: 't-1', topic: 'test.topic', payload: { phone: PHONE }, attempts: 1, traceId: null, replay: 0, ...over });

describe('worker logs without personal data (ADR-022 WO-1)', async () => {
  const logs = await captureJobLogs({ application: true });
  beforeEach(logs.clear);
  const expectClean = () => {
    for (const trace of [PHONE, EMAIL, ADDRESS, 'gọi', '    at ', 'payload', 'detail']) expect.soft(logs.text()).not.toContain(trace);
  };

  it('class and code: an application code, an SQLSTATE, and UNCLASSIFIED for everything else', () => {
    class Odd extends Error {
      code = 'EACCES';
    }
    expect(describeError(conflict('ORDER_NOT_DRAFT', { note: SECRET }))).toEqual({ errorClass: 'AppError', errorCode: 'ORDER_NOT_DRAFT' });
    expect(describeError(databaseError())).toEqual({ errorClass: 'DatabaseError', errorCode: '40P01' });
    expect(describeError(new Odd(SECRET))).toEqual({ errorClass: 'Odd', errorCode: 'UNCLASSIFIED' });
    expect(describeError(conflict(SECRET))).toEqual({ errorClass: 'AppError', errorCode: 'UNCLASSIFIED' });
    // An error that cannot even be read must not replace the clean one: its text would reach Redis.
    const unreadable = Object.defineProperty(new Error('x'), 'code', {
      get: () => {
        throw new Error(SECRET);
      },
    });
    expect(describeError(unreadable)).toEqual({ errorClass: 'Error', errorCode: 'UNCLASSIFIED' });
    expect(describeError(SECRET)).toEqual({ errorClass: 'NonError', errorCode: 'UNCLASSIFIED' });
  });

  it('a lost connection shows one of five fixed codes, never the host, port or address (FQ-1)', () => {
    const lost = (code: string) =>
      Object.assign(new Error(`connect ${code} 10.1.2.3:6379 db.internal.example`), { code, address: '10.1.2.3', port: 6379, hostname: 'db.internal.example', syscall: 'connect' });
    const shown = ['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EPIPE'];
    for (const code of [...shown, 'EACCES', 'ECONNREFUSED 10.1.2.3']) logs.log(workerError('events', lost(code)));
    expect(logs.lines().map((l) => l.errorCode)).toEqual([...shown, 'UNCLASSIFIED', 'UNCLASSIFIED']);
    for (const l of logs.lines()) expectFields(l, ['event', 'queue', 'errorClass', 'errorCode']);
    // The process's own pid, time and hostname are in every line, so only the error's values are searched for.
    for (const trace of ['10.1.2.3', '6379', 'db.internal.example', 'syscall']) expect(logs.lines().map((l) => JSON.stringify({ ...l, time: 0, pid: 0, hostname: '' })).join()).not.toContain(trace);
  });

  it('WRK-01 (inline) a success, a retry and a final failure write one line each, with exactly the allowed fields', async () => {
    let fail = false;
    const tx = new FakeRunner((text, params) => (text.includes('outbox_fail') ? [{ status: Number(params[2]) <= 1 ? 'dead' : 'pending' }] : []));
    const run = (maxAttempts: number) =>
      new InlineDispatcher(tx, { 'test.topic': () => (fail ? Promise.reject(databaseError()) : Promise.resolve()) }, { maxAttempts, backoffSeconds: 0 }, logs.log).dispatch(event());
    await run(8);
    fail = true;
    await run(8);
    await run(1);
    const lines = logs.lines();
    expect(lines.map((l) => [l.event, l.errorCode])).toEqual([
      ['job.completed', undefined],
      ['job.retry', '40P01'],
      ['job.dead', '40P01'],
    ]);
    for (const l of lines) expectFields(l, JOB_FIELDS[l.event!]!);
    expect(lines[0]).toMatchObject({ topic: 'test.topic', queue: 'inline', jobId: 'e-1', eventId: 'e-1', tenantId: 't-1', traceId: 'e-1', attempt: 1, maxAttempts: 8, waitMs: null });
    // The row was already done (or taken over): nothing runs again, so the line must not promise a retry.
    logs.clear();
    const gone = new FakeRunner(() => [{ status: null }]);
    await new InlineDispatcher(gone, { 'test.topic': () => Promise.reject(databaseError()) }, undefined, logs.log).dispatch(event());
    expect(logs.lines().map((l) => l.event)).toEqual(['job.dead']);
    expect(tx.tenantTransactions).toBe(0); // the handler opens its own; the dispatcher opens none
    expectClean();
  });

  it('what BullMQ gets holds class and code only, and never looks like one of its control errors', () => {
    const control = [new UnrecoverableError(SECRET), new DelayedError(SECRET), new WaitingError(SECRET), new WaitingChildrenError(SECRET), Worker.RateLimitError()];
    for (const original of [databaseError(), ...control]) {
      const f = new JobFailure(original);
      expect([f.name, f.message, f.stack]).toEqual(['JobFailure', `${original.constructor.name}:${describeError(original).errorCode}`, '']);
      expect(control.map((c) => c.name)).not.toContain(f.name);
      expect(f.message).not.toBe(Worker.RateLimitError().message);
      expect(control.some((c) => c.constructor !== Error && f instanceof (c.constructor as typeof Error))).toBe(false);
      expect(JobFailure.originalOf(f)).toBe(original);
      expect(inspect(f, { showHidden: true })).not.toContain(PHONE);
    }
  });

  it('a line is built from the list, whatever the caller passes', () => {
    const ids = { topic: 'a.b', queue: 'q', jobId: 'j', eventId: 'e', tenantId: 't', traceId: 'tr', attempt: 1, maxAttempts: 2, payload: SECRET } as JobIds;
    logs.log(jobFailed('job.dead', ids, { durationMs: 1, waitMs: 2 }, databaseError()));
    expectFields(logs.lines()[0], JOB_FIELDS['job.dead']!);
    expectClean();
  });

  it('WRK-03 (stored text) last_error is masked before it is sent to the database', async () => {
    const tx = new FakeRunner((text) => (text.includes('outbox_fail') ? [{ status: 'pending' }] : []));
    await new InlineDispatcher(tx, { 'test.topic': () => Promise.reject(databaseError()) }).dispatch(event());
    const stored = String(tx.queries.find((q) => q.text.includes('outbox_fail'))!.params[1]);
    expect(stored).toBe(`[DatabaseError:40P01] gọi [SĐT], [EMAIL], ${ADDRESS}`); // an address is not recognised (accepted, ADR-022 WO-1)
  });

  it('WRK-24 a relay error and a failed publish write class and code only, and the loop goes on', async () => {
    expect(await relayTurn({ runOnce: () => Promise.reject(databaseError()) }, logs.log)).toEqual({ claimed: 0, dispatched: 0, failed: 0 });
    expectFields(logs.lines('relay.error')[0], ['event', 'errorClass', 'errorCode']);
    logs.clear();
    class Broken extends OutboxDispatcher {
      dispatch = () => Promise.reject(new Error(SECRET));
    }
    const tx = new FakeRunner((text) => (text.includes('outbox_claim') ? [event() as unknown as Record<string, unknown>] : [{ status: 'dead' }]));
    expect(await new OutboxRelay(tx, new Broken(), { log: logs.log }).runOnce()).toEqual({ claimed: 1, dispatched: 0, failed: 1 });
    expectFields(logs.lines('relay.error')[0], ['event', 'topic', 'eventId', 'tenantId', 'traceId', 'errorClass', 'errorCode']);
    expectClean();
  });

  it('WRK-24 a failing shop in the lookup command prints its id, class and code; the other shops still run', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const failed = await runLookups(
      ['t-1', 't-2', 't-3'],
      { execute: (a) => (a.tenantId === 't-2' ? Promise.reject(databaseError()) : Promise.resolve({ claimed: 1, outcomes: { SUCCEEDED: 1 }, versionsSubmitted: 0 })) },
      { log: (l) => out.push(l), error: (l) => err.push(l) },
    );
    expect(failed).toBe(1);
    expect(out.map((l) => (JSON.parse(l) as { tenantId: string }).tenantId)).toEqual(['t-1', 't-3']);
    expect(err.map((l) => JSON.parse(l) as unknown)).toEqual([{ tenantId: 't-2', errorClass: 'DatabaseError', errorCode: '40P01' }]);
  });

  it('EXP-20 the recheck command works as the system through every version of each shop; a failing shop prints its id, class and code, and the others still run', async () => {
    const out: string[] = [];
    const err: string[] = [];
    const asked: unknown[] = [];
    const versions = {
      execute: (...call: unknown[]) => {
        asked.push(call);
        return asked.length === 1 ? Promise.reject(databaseError()) : Promise.resolve({ stale: 2, regenerated: 2 });
      },
    };
    expect(await recheckVersions(['t-1', 't-2'], versions, { log: (l) => out.push(l), error: (l) => err.push(l) })).toBe(1);
    expect(asked).toEqual(['t-1', 't-2'].map((tenantId) => [{ tenantId, userId: null }, { all: true }, 'versions rechecked']));
    expect(out).toEqual(['{"tenantId":"t-2","stale":2,"regenerated":2}']);
    expect(err).toEqual(['{"tenantId":"t-1","errorClass":"DatabaseError","errorCode":"40P01"}']);
  });

  it('EXP-20 a slip in --tenant is refused, never read as "every shop"', () => {
    expect([tenantArg([], 'c'), tenantArg(['--tenant', 'demo-a'], 'c'), tenantArg(['--tenant=demo-a'], 'c')]).toEqual([null, 'demo-a', 'demo-a']);
    for (const slip of [['--tenant'], ['--tenant', ''], ['--tenant='], ['demo-a'], ['--tenat', 'demo-a'], ['--tenant', '--all']]) {
      expect(() => tenantArg(slip, 'c'), slip.join(' ')).toThrow('usage: c [--tenant <slug>]');
    }
  });
});
