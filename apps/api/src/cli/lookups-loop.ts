import type { LookupRun, RunDueLookups } from '../modules/shipping/application/lookups';
import type { WorkerHealth } from '../shared/application/worker-health';
import { describeError } from '../shared/infrastructure/observability/job-log';
import { reportHealth } from '../worker-health';

/**
 * The due lookups of each shop, one after the other; one failing shop never stops the others. Returns how many failed.
 * Lines hold the shop's id, counts, and an error's class and code only (ADR-022 WO-1).
 */
export async function runLookups(
  tenantIds: readonly string[],
  lookups: Pick<RunDueLookups, 'execute'>,
  out: { log: (line: string) => void; error: (line: string) => void },
): Promise<number> {
  let failed = 0;
  for (const tenantId of tenantIds) {
    let run: LookupRun;
    try {
      run = await lookups.execute({ tenantId, userId: null });
    } catch (err) {
      failed++;
      out.error(JSON.stringify({ tenantId, ...describeError(err) }));
      continue;
    }
    out.log(JSON.stringify({ tenantId, ...run }));
  }
  return failed;
}

/**
 * The whole run of the command: the lookups, then one `worker.health` line, also when a shop failed (ADR-022 WO-0 point 4:
 * it is printed here too, so a worker that is down does not hide it). An error of the report changes no result.
 */
export async function lookupsThenHealth(
  tenantIds: readonly string[],
  lookups: Pick<RunDueLookups, 'execute'>,
  health: () => Promise<WorkerHealth>,
  out: { log: (line: string) => void; error: (line: string) => void },
): Promise<number> {
  const failed = await runLookups(tenantIds, lookups, out);
  await reportHealth(health, (line) => (line.event === 'worker.health' ? out.log(JSON.stringify(line)) : out.error(JSON.stringify(line))));
  return failed;
}
