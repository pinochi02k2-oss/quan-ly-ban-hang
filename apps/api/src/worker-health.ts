import type { WorkerHealth } from './shared/application/worker-health';
import { workerError, workerHealth, type JobLog } from './shared/infrastructure/observability/job-log';

/** One `worker.health` line; when the counts cannot be read, one `worker.error` line with class and code. Never throws. */
export async function reportHealth(read: () => Promise<WorkerHealth>, log: JobLog): Promise<void> {
  try {
    log(workerHealth(await read()));
  } catch (err) {
    log(workerError('health', err));
  }
}

/**
 * The worker's health report (ADR-022 WO-1): now and then once a minute, apart from the relay loop, so neither can stop
 * the other. A run is skipped while the previous one is still going. The returned function stops it and waits for that run.
 */
export function startHealthReports(read: () => Promise<WorkerHealth>, log: JobLog, everyMs = 60_000): () => Promise<void> {
  let running: Promise<void> | undefined;
  const turn = () => {
    running ??= reportHealth(read, log).finally(() => (running = undefined));
  };
  turn();
  const timer = setInterval(turn, everyMs);
  return async () => {
    clearInterval(timer);
    await running;
  };
}
