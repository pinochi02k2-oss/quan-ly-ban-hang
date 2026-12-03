/**
 * RR-01..RR-04: the decisions on a result of the role policy, and the refusal that stands for it (ADR-018 D3, S4.2B, S4.3;
 * review R4). The results here are made by hand, so that each condition is the only one that differs: a result that
 * evaluateRolePolicy() makes has conditions that cover one another.
 */
import { describe, expect, it } from 'vitest';
import { MigrationRefused } from './migrate-guard.ts';
import type { RolePolicyResult, RoleProblem, RolePolicySummary } from './role-policy.ts';
import { describeRoleResult, isRepairable, isRoleMissingOnly, MAX_PROBLEMS_IN_MESSAGE, RolePolicyRefused } from './role-refusal.ts';

const problem = (code: RoleProblem['code'], detail = `detail of ${code}`): RoleProblem => ({ code, detail });
const summary = (over: Partial<RolePolicySummary> = {}): RolePolicySummary => ({ problems: 1, memberOf: 0, hasMembers: 0, omitted: 0, ...over });
const made = (status: RolePolicyResult['status'], problems: RoleProblem[], over: Partial<RolePolicySummary> = {}): RolePolicyResult =>
  ({ status, problems, summary: summary({ problems: problems.length, ...over }) }) as RolePolicyResult;

describe('isRepairable', () => {
  it('RR-01 is true only for violations that are all ATTRIBUTE_WRONG or INHERIT, with the exact counts saying so', () => {
    expect(isRepairable(made('violations', [problem('INHERIT')]))).toBe(true);
    expect(isRepairable(made('violations', [problem('ATTRIBUTE_WRONG'), problem('INHERIT')]))).toBe(true);
    // one condition at a time
    expect(isRepairable(made('unassessable', [problem('INHERIT')]))).toBe(false);
    expect(isRepairable(made('compliant', []))).toBe(false);
    expect(isRepairable(made('violations', [problem('INHERIT')], { memberOf: 1 }))).toBe(false);
    expect(isRepairable(made('violations', [problem('INHERIT')], { hasMembers: 1 }))).toBe(false);
    expect(isRepairable(made('violations', [problem('INHERIT')], { omitted: 1 }))).toBe(false);
    expect(isRepairable(made('violations', []))).toBe(false);
    expect(isRepairable(made('violations', [problem('INHERIT')], { problems: 2 }))).toBe(false); // the list is shorter than the count
    expect(isRepairable(made('violations', [problem('ATTRIBUTE_WRONG'), problem('MEMBER_OF')]))).toBe(false); // one that is not repairable is enough
    expect(isRepairable(made('violations', [problem('INHERIT'), problem('HAS_MEMBERS')]))).toBe(false);
    for (const code of ['ROLE_MISSING', 'MEMBER_OF', 'HAS_MEMBERS', 'CATALOG_INCOMPLETE'] as const) expect(isRepairable(made('violations', [problem(code)])), code).toBe(false);
  });
});

describe('isRoleMissingOnly', () => {
  it('RR-02 is true only for exactly one problem, ROLE_MISSING, counted once and with nothing left out', () => {
    expect(isRoleMissingOnly(made('violations', [problem('ROLE_MISSING')]))).toBe(true);
    expect(isRoleMissingOnly(made('unassessable', [problem('ROLE_MISSING')]))).toBe(false);
    expect(isRoleMissingOnly(made('compliant', []))).toBe(false);
    expect(isRoleMissingOnly(made('violations', [problem('ROLE_MISSING'), problem('ROLE_MISSING')]))).toBe(false);
    expect(isRoleMissingOnly(made('violations', [problem('ROLE_MISSING')], { problems: 2 }))).toBe(false);
    expect(isRoleMissingOnly(made('violations', [problem('ROLE_MISSING')], { omitted: 1 }))).toBe(false);
    expect(isRoleMissingOnly(made('violations', [problem('INHERIT')]))).toBe(false);
    expect(isRoleMissingOnly(made('violations', []))).toBe(false);
  });
});

describe('describeRoleResult', () => {
  it('RR-03 says the state and the first five problems, and how many more there are, from the exact count', () => {
    expect(MAX_PROBLEMS_IN_MESSAGE).toBe(5);
    expect(describeRoleResult(made('violations', [problem('INHERIT', 'a'), problem('ATTRIBUTE_WRONG', 'b'), problem('MEMBER_OF', 'c')]))).toBe('violations: a; b; c');
    const five = ['a', 'b', 'c', 'd', 'e'].map((d) => problem('MEMBER_OF', d));
    expect(describeRoleResult(made('violations', five))).toBe('violations: a; b; c; d; e');
    expect(describeRoleResult(made('violations', five, { problems: 6 }))).toBe('violations: a; b; c; d; e (1 more not shown)');
    const seven = [...five, problem('MEMBER_OF', 'f'), problem('MEMBER_OF', 'g')];
    expect(describeRoleResult(made('violations', seven))).toBe('violations: a; b; c; d; e (2 more not shown)');
    expect(describeRoleResult(made('violations', seven, { problems: 9 }))).toBe('violations: a; b; c; d; e (4 more not shown)');
    expect(describeRoleResult(made('unassessable', [problem('CATALOG_INCOMPLETE', 'x')]))).toBe('unassessable: x');
  });
});

describe('RolePolicyRefused', () => {
  it('RR-04 is a refusal ROLE_POLICY with the words of its caller, the problems as code and detail only, and the result it was made from', () => {
    const role = made('violations', [{ ...problem('INHERIT', 'lsc_app is INHERIT (policy: NOINHERIT)'), attribute: 'INHERIT', expected: false, actual: true }]);
    const refusal = new RolePolicyRefused(role, 'the password is not reset: ');
    expect(refusal).toBeInstanceOf(MigrationRefused);
    expect(refusal.code).toBe('ROLE_POLICY');
    expect(refusal.message).toBe('ROLE_POLICY: the password is not reset: lsc_app does not meet the role policy (ADR-018 D3), violations: lsc_app is INHERIT (policy: NOINHERIT)');
    expect(refusal.problems).toEqual([{ code: 'INHERIT', detail: 'lsc_app is INHERIT (policy: NOINHERIT)' }]);
    expect(refusal.role).toBe(role);
  });
});
