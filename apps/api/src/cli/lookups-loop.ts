import type { RunDueLookups } from '../modules/shipping/application/lookups';
import type { WorkerHealth } from '../shared/application/worker-health';
import { reportHealth } from '../worker-health';
import { eachShop, type Lines } from './shops-loop';

/** The due lookups of each shop. Returns how many shops failed. */
export const runLookups = (tenantIds: readonly string[], lookups: Pick<RunDueLookups, 'execute'>, out: Lines): Promise<number> =>
  eachShop(tenantIds, (tenantId) => lookups.execute({ tenantId, userId: null }), out);

/**
 * The whole run of the command: the lookups, then one `worker.health` line, also when a shop failed (ADR-022 WO-0 point 4:
 * it is printed here too, so a worker that is down does not hide it). An error of the report changes no result.
 */
export async function lookupsThenHealth(
  tenantIds: readonly string[],
  lookups: Pick<RunDueLookups, 'execute'>,
  health: () => Promise<WorkerHealth>,
  out: Lines,
): Promise<number> {
  const failed = await runLookups(tenantIds, lookups, out);
  await reportHealth(health, (line) => (line.event === 'worker.health' ? out.log(JSON.stringify(line)) : out.error(JSON.stringify(line))));
  return failed;
}
