import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { scheduleEvents } from '../src/cli/schedule-events';
import { loadConfig } from '../src/config';
import { COMMAND_TOPICS } from '../src/modules/worker-operations/infrastructure/job-schedules';
import { LOOKUP_SCHEDULE_EVERY_MS, startLookupSchedule } from '../src/worker-schedule';
import { silentListener } from './support/cli';
import { captureJobLogs, expectFields } from './support/worker-logs';

/** WRK-31 and WRK-32 (ADR-022 WO-4, 11.H.3), without a database. */
const key = (n: number) => Buffer.alloc(32, n).toString('base64');
const ENV = {
  NODE_ENV: 'test',
  DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none',
  JWT_SECRET: 'x'.repeat(32),
  TOTP_ENCRYPTION_KEY: key(1),
  PII_ENCRYPTION_KEY: key(2),
  PII_HMAC_KEY: key(3),
  CREDENTIAL_ENCRYPTION_KEY: key(4),
};

describe('WRK-31 the setting and the timer', async () => {
  const logs = await captureJobLogs();
  beforeEach(() => {
    logs.clear();
    vi.useFakeTimers();
  });
  afterEach(() => vi.useRealTimers());

  it('is off by default, and any value but on and off refuses the start', () => {
    expect(loadConfig(ENV).CARRIER_LOOKUP_SCHEDULE).toBe('off');
    for (const v of ['on', 'off'] as const) expect(loadConfig({ ...ENV, CARRIER_LOOKUP_SCHEDULE: v }).CARRIER_LOOKUP_SCHEDULE).toBe(v);
    for (const v of ['true', 'false', '1', 'ON', '']) expect(() => loadConfig({ ...ENV, CARRIER_LOOKUP_SCHEDULE: v }), v).toThrow(/CARRIER_LOOKUP_SCHEDULE/);
  });

  it('off: no timer exists and nothing is called', async () => {
    const call = vi.fn(() => Promise.resolve(0));
    const stop = startLookupSchedule('off', call, logs.log);
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(10 * LOOKUP_SCHEDULE_EVERY_MS);
    await stop();
    expect(call).not.toHaveBeenCalled();
  });

  it('on: a call at once and every ten seconds; an error is one clean line and the next call still happens; stopping ends it', async () => {
    expect(LOOKUP_SCHEDULE_EVERY_MS).toBe(10_000);
    const call = vi.fn(() => Promise.resolve(3)).mockRejectedValueOnce(new Error('khách 0987123654'));
    const stop = startLookupSchedule('on', call, logs.log);
    await vi.advanceTimersByTimeAsync(0);
    expect(call).toHaveBeenCalledTimes(1);
    await vi.advanceTimersByTimeAsync(20_000);
    expect(call).toHaveBeenCalledTimes(3);
    expect(logs.lines()).toHaveLength(1); // a call that works writes nothing
    expectFields(logs.lines()[0], ['event', 'queue', 'errorClass', 'errorCode']);
    expect(logs.lines()[0]).toMatchObject({ event: 'worker.error', queue: 'schedule', errorClass: 'Error', errorCode: 'UNCLASSIFIED' });
    expect(logs.text()).not.toContain('0987123654');
    await stop();
    expect(vi.getTimerCount()).toBe(0);
    await vi.advanceTimersByTimeAsync(60_000);
    expect(call).toHaveBeenCalledTimes(3);
  });

  it('a call that hangs is not doubled; every six skipped calls write SCHEDULE_STUCK; stopping waits for the call', async () => {
    let end!: () => void;
    const call = vi.fn(() => new Promise<number>((r) => (end = () => r(0))));
    const stop = startLookupSchedule('on', call, logs.log);
    await vi.advanceTimersByTimeAsync(50_000);
    expect([call.mock.calls.length, logs.lines().length]).toEqual([1, 0]);
    await vi.advanceTimersByTimeAsync(10_000);
    expect(logs.lines()).toHaveLength(1);
    expect(logs.lines()[0]).toMatchObject({ event: 'worker.error', queue: 'schedule', errorCode: 'SCHEDULE_STUCK' });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(logs.lines()).toHaveLength(2);
    // It ends: the count starts again.
    end();
    await vi.advanceTimersByTimeAsync(10_000);
    expect(call).toHaveBeenCalledTimes(2);
    await vi.advanceTimersByTimeAsync(50_000);
    expect(logs.lines()).toHaveLength(2);
    let stopped = false;
    const stopping = stop().then(() => (stopped = true));
    await vi.advanceTimersByTimeAsync(100);
    expect(stopped).toBe(false);
    end();
    await stopping;
    expect(call).toHaveBeenCalledTimes(2);
  });
});

describe('WRK-32 the arguments of the command', () => {
  const run = async (argv: string[], adminUrl: string | undefined) => {
    const out: string[] = [];
    const err: string[] = [];
    return { code: await scheduleEvents(argv, adminUrl, { log: (l) => out.push(l), error: (l) => err.push(l) }), out, err };
  };

  it('a missing, unknown or lookup topic, or any other wrong use, prints the usage and exits 2 without a connection', async () => {
    const server = await silentListener();
    try {
      const url = `postgres://nobody@127.0.0.1:${server.port}/none`;
      const topic = ['--topic', 'privacy.retention'];
      for (const argv of [
        [],
        ['--topic'],
        ['--topic', ''],
        ['--topic', 'all'],
        ['--topic', 'order.created'],
        ['--topic', 'constructor'],
        ['--topic', 'carrier.lookups_due'],
        ['privacy.retention'],
        ['--topic', 'tracking.poll', ...topic],
        // A slip in --tenant must never become a run over every shop.
        [...topic, '--tenant'],
        [...topic, '--tenant', ''],
        [...topic, '--tenant='],
        ['--tenant', ...topic],
        [...topic, '--tenant', 'a', '--tenant', 'b'],
        [...topic, 'shop-a'],
        [...topic, '--shop', 'shop-a'],
      ]) {
        const r = await run(argv, url);
        expect([r.code, r.out, r.err.length], argv.join(' ')).toEqual([2, [], 1]);
        expect(r.err[0]).toMatch(/^usage: job-schedules --topic </);
      }
      await server.settle();
      expect(server.connections()).toBe(0);
    } finally {
      await server.stop();
    }
  });

  it('the five topics of the D2 host and no other; without DATABASE_ADMIN_URL it refuses with exit 1', async () => {
    expect([...COMMAND_TOPICS].sort()).toEqual(['audit.anchor', 'followup.tick', 'privacy.retention', 'shipping.cod_sweep', 'tracking.poll']);
    for (const topic of COMMAND_TOPICS) expect(await run(['--topic', topic], undefined)).toEqual({ code: 1, out: [], err: ['DATABASE_ADMIN_URL is required to read the shops'] });
  });

  it('a database that cannot be reached: exit 1 with class and code, never the address or the password', async () => {
    const server = await silentListener();
    await server.stop();
    const r = await run(['--topic', 'audit.anchor'], `postgres://nobody:geheim@127.0.0.1:${server.port}/none`);
    expect(r).toEqual({ code: 1, out: [], err: ['{"errorClass":"Error","errorCode":"ECONNREFUSED"}'] });
  });
});
