import pg from 'pg';
import { AppError } from '../../application/errors';
import type { WorkerHealth } from '../../application/worker-health';

/**
 * Structured worker logs (ADR-022 WO-1). Every line is built field by field from a fixed list: never the payload, an error's
 * message, stack or database detail. Someone investigating reads the outbox row through `eventId`.
 */
export interface ErrorSummary {
  errorClass: string;
  errorCode: string;
}

const CLASS_NAME = /^[A-Za-z_$][\w$]{0,63}$/;
const APP_CODE = /^[A-Z][A-Z0-9_]{1,63}$/;
const SQLSTATE = /^[0-9A-Z]{5}$/;
/** A lost connection: exactly these five constants of Node.js (founder decision FQ-1, 2026-12-22). */
const CONNECTION_CODES: ReadonlySet<string> = new Set(['ECONNREFUSED', 'ECONNRESET', 'ETIMEDOUT', 'ENOTFOUND', 'EPIPE']);

const SUMMARY = /^([A-Za-z_$][\w$]{0,63}):([A-Z0-9][A-Z0-9_]{1,63})$/;

/** Reads `Class:CODE`, the form BullMQ and `last_error` hold; null for any other text. */
export function parseErrorSummary(text: string): ErrorSummary | null {
  const m = SUMMARY.exec(text);
  return m ? { errorClass: m[1]!, errorCode: m[2]! } : null;
}

/** An error of which only class and code are known, e.g. read back from a failed job. */
export class SummarisedError extends Error {
  constructor(
    readonly summary: ErrorSummary,
    message: string,
  ) {
    super(message);
  }
}

/** The class name, and an application code, an SQLSTATE or a connection code; anything else is UNCLASSIFIED. Never throws. */
export function describeError(err: unknown): ErrorSummary {
  try {
    return readError(err);
  } catch {
    return { errorClass: 'Error', errorCode: 'UNCLASSIFIED' }; // e.g. a property that throws when it is read
  }
}

function readError(err: unknown): ErrorSummary {
  if (err instanceof SummarisedError) return { errorClass: err.summary.errorClass, errorCode: err.summary.errorCode };
  const name = err instanceof Error ? err.constructor.name : 'NonError';
  const errorClass = CLASS_NAME.test(name) ? name : 'Error';
  if (err instanceof AppError && APP_CODE.test(err.code)) return { errorClass, errorCode: err.code };
  if (err instanceof pg.DatabaseError && err.code !== undefined && SQLSTATE.test(err.code)) return { errorClass, errorCode: err.code };
  const code: unknown = err instanceof Error && 'code' in err ? err.code : undefined;
  if (typeof code === 'string' && CONNECTION_CODES.has(code)) return { errorClass, errorCode: code };
  return { errorClass, errorCode: 'UNCLASSIFIED' };
}

export interface JobIds {
  topic: string | null;
  queue: string;
  jobId: string | null;
  eventId: string | null;
  tenantId: string | null;
  /** ADR-022 WO-2: the trace of the request that started the work, or the event's own id. */
  traceId: string | null;
  attempt: number | null;
  maxAttempts: number | null;
}
export interface JobTimes {
  /** From the start of this attempt to its end. */
  durationMs: number | null;
  /** From publishing to the start of this attempt (on a retry it includes the earlier attempts); null in inline mode. */
  waitMs: number | null;
}

export type JobLogLine =
  | ({ event: 'job.completed' } & JobIds & JobTimes)
  | ({ event: 'job.retry' | 'job.dead' } & JobIds & JobTimes & ErrorSummary)
  | ({ event: 'job.stalled' } & JobIds)
  | ({ event: 'relay.error' } & ErrorSummary)
  | ({ event: 'relay.error'; topic: string; eventId: string; tenantId: string; traceId: string } & ErrorSummary)
  | ({ event: 'worker.error'; queue: string } & ErrorSummary)
  | ({ event: 'worker.health' } & WorkerHealth);

export type JobLog = (line: JobLogLine) => void;
export const noJobLog: JobLog = () => undefined;

const ids = (j: JobIds): JobIds => ({ topic: j.topic, queue: j.queue, jobId: j.jobId, eventId: j.eventId, tenantId: j.tenantId, traceId: j.traceId, attempt: j.attempt, maxAttempts: j.maxAttempts });
const times = (t: JobTimes): JobTimes => ({ durationMs: t.durationMs, waitMs: t.waitMs });

export const jobCompleted = (j: JobIds, t: JobTimes): JobLogLine => ({ event: 'job.completed', ...ids(j), ...times(t) });
export const jobFailed = (event: 'job.retry' | 'job.dead', j: JobIds, t: JobTimes, err: unknown): JobLogLine => ({ event, ...ids(j), ...times(t), ...describeError(err) });
export const jobStalled = (j: JobIds): JobLogLine => ({ event: 'job.stalled', ...ids(j) });
export const relayError = (err: unknown): JobLogLine => ({ event: 'relay.error', ...describeError(err) });
export const publishError = (e: { topic: string; id: string; tenantId: string; traceId?: string | null }, err: unknown): JobLogLine => ({
  event: 'relay.error',
  topic: e.topic,
  eventId: e.id,
  tenantId: e.tenantId,
  traceId: e.traceId ?? e.id,
  ...describeError(err),
});
export const workerError = (queue: string, err: unknown): JobLogLine => ({ event: 'worker.error', queue, ...describeError(err) });

export const workerHealth = (h: WorkerHealth): JobLogLine => ({
  event: 'worker.health',
  deadEvents: h.deadEvents,
  stuckEvents: h.stuckEvents,
  reclaimedEvents: h.reclaimedEvents,
  oldestWaitingSeconds: h.oldestWaitingSeconds,
  lookupsLate: h.lookupsLate,
  unknownOver1h: h.unknownOver1h,
  unknownOver25h: h.unknownOver25h,
  requestingExpired: h.requestingExpired,
});

const LEVEL = { 'job.completed': 'log', 'job.retry': 'warn', 'job.stalled': 'warn', 'job.dead': 'error', 'relay.error': 'error', 'worker.error': 'error', 'worker.health': 'log' } as const;

/** Writes each line through the application's logger, as an object without a message. */
export function jobLogTo(logger: Record<'log' | 'warn' | 'error', (line: object) => void>): JobLog {
  return (line) => logger[LEVEL[line.event]](line);
}
