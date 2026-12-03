/**
 * The refusal that stands for a role that does not meet the policy (ADR-018 D3, Proposed; S4.2B), shared by the
 * migration run, the status command and provisioning. Private to this package. Nothing here connects to anything.
 */
import { MigrationRefused } from './migrate-guard.ts';
import { POLICY_ROLE, type RolePolicyResult } from './role-policy.ts';

/** The most problems named in the text of a refusal; the result itself keeps them all (bounded by role-policy.ts). */
export const MAX_PROBLEMS_IN_MESSAGE = 5;

/** The state of the role in words, bounded. Only text of this project and bounded names reach it, never a password. */
export function describeRoleResult(result: RolePolicyResult): string {
  const shown = result.problems.slice(0, MAX_PROBLEMS_IN_MESSAGE).map((problem) => problem.detail);
  const unshown = result.summary.problems - shown.length;
  const more = unshown > 0 ? ` (${unshown} more not shown)` : '';
  return `${result.status}: ${shown.join('; ')}${more}`;
}

/** A MigrationRefused that also carries the result it was made from, so that the status command does not read the catalog twice. */
export class RolePolicyRefused extends MigrationRefused {
  readonly role: RolePolicyResult;
  constructor(role: RolePolicyResult, prefix: string) {
    super('ROLE_POLICY', `${prefix}${POLICY_ROLE} does not meet the role policy (ADR-018 D3), ${describeRoleResult(role)}`, role.problems.map((p) => ({ code: p.code, detail: p.detail })));
    this.role = role;
  }
}

/** Whether a result is exactly "the role does not exist" and nothing else. */
export function isRoleMissingOnly(result: RolePolicyResult): boolean {
  return result.status === 'violations' && result.problems.length === 1 && result.problems[0]!.code === 'ROLE_MISSING' && result.summary.problems === 1 && result.summary.omitted === 0;
}

/**
 * Whether every problem is one that restating the attributes of the role repairs (ADR-018 D3.3, founder Q6): only
 * ATTRIBUTE_WRONG and INHERIT, no membership in either direction, nothing left out of the list, nothing unassessable.
 * Decided from the exact counts of `summary`, not from the list, which is bounded.
 */
export function isRepairable(result: RolePolicyResult): boolean {
  return (
    result.status === 'violations' &&
    result.summary.memberOf === 0 &&
    result.summary.hasMembers === 0 &&
    result.summary.omitted === 0 &&
    result.problems.length > 0 &&
    result.problems.length === result.summary.problems &&
    result.problems.every((problem) => problem.code === 'ATTRIBUTE_WRONG' || problem.code === 'INHERIT')
  );
}
