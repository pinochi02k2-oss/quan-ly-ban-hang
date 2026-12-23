import 'reflect-metadata';
import { Writable } from 'node:stream';
import { Test } from '@nestjs/testing';
import { Logger } from 'nestjs-pino';
import { pino } from 'pino';
import { expect } from 'vitest';
import { jobLogTo, type JobLog } from '../../src/shared/infrastructure/observability/job-log';
import { loggingModule } from '../../src/shared/infrastructure/observability/logging';

export type LogLine = Record<string, unknown> & { event?: string };

/**
 * The worker's log function with the JSON lines it writes. nestjs-pino keeps the first logger of a process and ignores later
 * destinations, so most tests write through pino itself. `application: true` uses the application's logging module: once per
 * test file, before anything else creates a logger.
 */
export async function captureJobLogs(options: { application?: boolean } = {}): Promise<{ log: JobLog; text: () => string; lines: (event?: string) => LogLine[]; clear: () => void }> {
  let text = '';
  const destination = new Writable({
    write(chunk: Buffer, _enc, cb) {
      text += chunk.toString('utf8');
      cb();
    },
  });
  let log: JobLog;
  if (options.application) {
    const m = await Test.createTestingModule({ imports: [loggingModule({ level: 'trace', destination })] }).compile();
    log = jobLogTo(m.get(Logger, { strict: false }));
  } else {
    const p = pino({ level: 'trace' }, destination);
    log = jobLogTo({ log: (o) => p.info(o), warn: (o) => p.warn(o), error: (o) => p.error(o) });
  }
  return {
    log,
    text: () => text,
    lines: (event) =>
      text
        .split('\n')
        .filter(Boolean)
        .map((l) => JSON.parse(l) as LogLine)
        .filter((l) => event === undefined || l.event === event),
    clear: () => {
      text = '';
    },
  };
}

const IDS = ['event', 'topic', 'queue', 'jobId', 'eventId', 'tenantId', 'traceId', 'attempt', 'maxAttempts'];
const TIMES = ['durationMs', 'waitMs'];
const ERROR = ['errorClass', 'errorCode'];
/** ADR-022 WO-1 (STEP_11H1_PLAN §3.2): the complete list of fields of each job line; `traceId` since 11.H.2a. */
export const JOB_FIELDS: Record<string, string[]> = {
  'job.completed': [...IDS, ...TIMES],
  'job.retry': [...IDS, ...TIMES, ...ERROR],
  'job.dead': [...IDS, ...TIMES, ...ERROR],
  'job.stalled': IDS,
};
/** The complete list of fields of the health line (11.H.2b): counts only. */
export const HEALTH_LINE = ['event', 'deadEvents', 'stuckEvents', 'reclaimedEvents', 'oldestWaitingSeconds', 'lookupsLate', 'unknownOver1h', 'unknownOver25h', 'requestingExpired'];
const BASE = ['level', 'time', 'pid', 'hostname'];

/** Exactly these fields: one more or one less fails. */
export function expectFields(line: LogLine | undefined, fields: readonly string[]): void {
  expect(line).toBeDefined();
  expect(Object.keys(line!).filter((k) => !BASE.includes(k)).sort()).toEqual([...fields].sort());
}
