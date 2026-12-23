import { AsyncLocalStorage } from 'node:async_hooks';

/**
 * The trace of the current request or job (ADR-022 WO-2). It follows the asynchronous calls, so use cases do not pass it
 * on; `Db` copies it into each shop transaction, where the outbox and audit writers read it.
 * `traceId` is always made by the server, never taken from a header, because the audit log cannot be erased. It is not
 * the trace id of OpenTelemetry (`tracing.ts`).
 */
export interface Trace {
  traceId: string;
  /** The outbox event being handled; null in an HTTP request. */
  eventId: string | null;
}

const storage = new AsyncLocalStorage<Trace>();

/** Undefined outside a request or job, e.g. in a command. */
export const currentTrace = (): Trace | undefined => storage.getStore();

export const runInTrace = <T>(trace: Trace, fn: () => T): T => storage.run(trace, fn);
