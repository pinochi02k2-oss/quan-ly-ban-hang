import type { AppConfig } from './config';
import { SummarisedError, workerError, type JobLog } from './shared/infrastructure/observability/job-log';
import { startRepeating } from './worker-timer';

/** Three calls per slot of 30 seconds: a call every 30 seconds would drift against the slots and sometimes miss one. */
export const LOOKUP_SCHEDULE_EVERY_MS = 10_000;
/** A call that still hangs after this many skipped turns is reported: the server cannot end it when the connection is dead. */
const STUCK_AFTER = 6;

/**
 * The worker's schedule for `carrier.lookups_due` (ADR-022 WO-4), apart from the relay loop. Off: no timer, no call. An error
 * is one `worker.error` line, and the next call runs as usual. The returned function stops it and waits for a running call.
 */
export function startLookupSchedule(setting: AppConfig['CARRIER_LOOKUP_SCHEDULE'], call: () => Promise<unknown>, log: JobLog, everyMs = LOOKUP_SCHEDULE_EVERY_MS): () => Promise<void> {
  if (setting !== 'on') return () => Promise.resolve();
  return startRepeating(
    async () => {
      try {
        await call();
      } catch (err) {
        log(workerError('schedule', err));
      }
    },
    everyMs,
    (skipped) => {
      if (skipped % STUCK_AFTER === 0) log(workerError('schedule', new SummarisedError({ errorClass: 'Error', errorCode: 'SCHEDULE_STUCK' }, 'the last call has not ended')));
    },
  );
}
