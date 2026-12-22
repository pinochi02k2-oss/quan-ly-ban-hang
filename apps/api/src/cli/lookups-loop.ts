import type { LookupRun, RunDueLookups } from '../modules/shipping/application/lookups';
import { describeError } from '../shared/infrastructure/observability/job-log';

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
