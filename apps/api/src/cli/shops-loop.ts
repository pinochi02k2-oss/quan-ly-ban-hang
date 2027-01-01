import { parseArgs } from 'node:util';
import type { MarkStaleVersions } from '../modules/exports/application/versions';
import { describeError } from '../shared/infrastructure/observability/job-log';
import { Refusal } from './failure-text';

export interface Lines {
  log: (line: string) => void;
  error: (line: string) => void;
}

/** The slug given by `--tenant`, or null for every shop. A slip (no value, an unknown option) is refused: it must never mean every shop. */
export function tenantArg(argv: readonly string[], command: string): string | null {
  let slug: string | undefined;
  try {
    slug = parseArgs({ args: [...argv], options: { tenant: { type: 'string' } } }).values.tenant;
  } catch {
    slug = '';
  }
  if (slug === '') throw new Refusal(`usage: ${command} [--tenant <slug>]`);
  return slug ?? null;
}

/**
 * Runs `work` for each shop, one after the other; one failing shop never stops the others. Returns how many failed.
 * Lines hold the shop's id, the counts of `work`, and an error's class and code only (ADR-022 WO-1).
 */
export async function eachShop(tenantIds: readonly string[], work: (tenantId: string) => Promise<object>, out: Lines): Promise<number> {
  let failed = 0;
  for (const tenantId of tenantIds) {
    let counts: object;
    try {
      counts = await work(tenantId);
    } catch (err) {
      failed++;
      out.error(JSON.stringify({ tenantId, ...describeError(err) }));
      continue;
    }
    out.log(JSON.stringify({ tenantId, ...counts }));
  }
  return failed;
}

/** `exports:recheck`, as the system: a new version has no creator, so everybody who may approve still may (SoD-2). */
export const recheckVersions = (tenantIds: readonly string[], versions: Pick<MarkStaleVersions, 'execute'>, out: Lines): Promise<number> =>
  eachShop(tenantIds, (tenantId) => versions.execute({ tenantId, userId: null }, { all: true }, 'versions rechecked'), out);
