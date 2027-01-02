/**
 * The migration planner (ADR-018 D1). Pure: no database. MIG numbers are those of the P2 design.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { HELD_MIGRATIONS } from '../../../packages/db/src/held';
import {
  planMigrations,
  planRepositoryMigrations,
  type MigrationFile,
  type MigrationHistory,
  type MigrationPlan,
  type ProblemCode,
} from '../../../packages/db/src/plan';

const MIGRATIONS = join(__dirname, '../../../packages/db/migrations');
const HELD_0040 = '0040_function_relation_qualification.sql';
/** The files after 0040, oldest first (11.B.1 to the late-waybill keep, then Phase 12: 11.C to 11.H.3, then Phase 13: 13.F). */
const AFTER_0040 = ['0041_one_live_submission_per_order.sql', '0042_dedicated_carrier_roles.sql', '0043_step_up_challenges.sql', '0044_submission_channel.sql', '0045_import_operator_block.sql', '0046_file_b_placeholder_rows.sql', '0047_file_b_completion.sql', '0048_r12_marker_grant.sql', '0049_lookup_schedule.sql', '0050_carrier_resolutions.sql', '0051_carrier_result_exceptions.sql', '0052_order_holds.sql', '0053_report_late_success_permission.sql', '0054_system_role_change_audit.sql', '0055_late_waybill_adoptions.sql', '0056_payment_reject_sod.sql', '0057_comment_redaction_final.sql', '0058_outbox_trace_id.sql', '0059_replay_and_worker_health.sql', '0060_erased_customer_guard.sql', '0061_reseal_order_address.sql', '0062_policy_heads.sql', '0063_order_content_version.sql', '0064_order_confirmer_role.sql', '0065_order_change_requests.sql', '0066_order_cancellations.sql', '0067_later_orders.sql', '0068_order_lists.sql', '0069_job_schedules.sql', '0070_cod_exception_closing.sql', '0071_import_block_warnings.sql'];

const bytes = (text: string) => new TextEncoder().encode(text);
const sha = (data: Uint8Array) => createHash('sha256').update(data).digest('hex');
const file = (name: string, text = `select '${name}';`): MigrationFile => ({ name, bytes: bytes(text) });
const [A, B, C, D] = ['0001_a.sql', '0002_b.sql', '0003_c.sql', '0004_d.sql'] as const;
const FILES = [file(A), file(B), file(C), file(D)];
const HOLD_C = [{ name: C, sha256: sha(FILES[2]!.bytes), reason: 'test' }];
const history = (...applied: string[]): MigrationHistory => ({ applied, databaseHasObjects: applied.length > 0 });
const EMPTY = history();

const names = (plan: MigrationPlan) => ('apply' in plan ? plan.apply.map((m) => m.name) : undefined);
const codes = (plan: MigrationPlan): ProblemCode[] => (plan.status === 'rejected' ? plan.problems.map((p) => p.code) : []);

const repository = (): MigrationFile[] =>
  readdirSync(MIGRATIONS)
    .filter((f) => f.endsWith('.sql'))
    .map((name) => ({ name, bytes: readFileSync(join(MIGRATIONS, name)) }));
const upTo = (n: number) =>
  history(
    ...repository()
      .map((f) => f.name)
      .sort()
      .slice(0, n),
  );

describe('planning without anything held', () => {
  it('applies every pending file in number order, whatever order the files are given in', () => {
    const plan = planMigrations([FILES[3]!, FILES[1]!, FILES[0]!, FILES[2]!], history(A), []);
    expect(plan.status).toBe('apply');
    expect(names(plan)).toEqual([B, C, D]);
  });

  it('applies nothing when everything is recorded', () => {
    expect(planMigrations(FILES, history(A, B, C, D), [])).toEqual({ status: 'apply', apply: [] });
  });

  it('hands back the SHA-256 and the text of exactly the bytes given (MIG-34)', () => {
    const data = bytes('select 1; -- tiếng Việt\r\n');
    const expected = sha(data);
    const plan = planMigrations([{ name: A, bytes: data }], EMPTY, []);
    data.fill(0x20); // a later change to the buffer cannot reach what was planned
    expect(plan).toEqual({ status: 'apply', apply: [{ name: A, sha256: expected, sql: 'select 1; -- tiếng Việt\r\n' }] });
    expect(sha(bytes('select 1; -- tiếng Việt\r\n'))).toBe(expected);
  });
});

describe('a pending held migration', () => {
  it('MIG-18 refuses the whole run by default, also the files before it, and lists nothing to apply', () => {
    expect(planMigrations(FILES, EMPTY, HOLD_C)).toEqual({ status: 'held_pending', held: C });
    expect(planMigrations(FILES, history(A, B), HOLD_C)).toEqual({ status: 'held_pending', held: C });
  });

  it('MIG-20 stop-before applies only the files before it, and nothing once the database is just before it', () => {
    const plan = planMigrations(FILES, EMPTY, HOLD_C, { stopBeforeHeld: true });
    expect(plan).toMatchObject({ status: 'stopped_before_held', held: C });
    expect(names(plan)).toEqual([A, B]);
    expect(planMigrations(FILES, history(A, B), HOLD_C, { stopBeforeHeld: true })).toEqual({ status: 'stopped_before_held', apply: [], held: C });
  });

  it('never skips it: no later file is planned in either mode', () => {
    for (const options of [{}, { stopBeforeHeld: true }]) {
      const plan = planMigrations(FILES, history(A, B), HOLD_C, options);
      expect(names(plan) ?? []).not.toContain(D);
    }
  });

  it('only the boolean true asks for stop-before', () => {
    for (const stopBeforeHeld of ['true', 'false', 1, {}, false, undefined]) {
      expect(planMigrations(FILES, EMPTY, HOLD_C, { stopBeforeHeld: stopBeforeHeld as boolean }).status, String(stopBeforeHeld)).toBe('held_pending');
    }
  });

  it('MIG-25 a database that records it is rejected, with or without files pending, in both modes', () => {
    for (const past of [history(A, B, C), history(A, B, C, D)]) {
      for (const options of [{}, { stopBeforeHeld: true }]) {
        const plan = planMigrations(FILES, past, HOLD_C, options);
        expect(codes(plan)).toEqual(['HELD_RECORDED']);
        expect(plan).not.toHaveProperty('apply');
      }
    }
  });

  it('stop-before with nothing held is an ordinary plan', () => {
    expect(planMigrations(FILES, history(A, B, C), [], { stopBeforeHeld: true }).status).toBe('apply');
  });
});

describe('files that are rejected before anything is planned (MIG-24)', () => {
  const rejected = (files: MigrationFile[], held = [] as typeof HOLD_C) => codes(planMigrations(files, EMPTY, held, { stopBeforeHeld: true }));

  it('a byte order mark, invalid UTF-8, and a held file with another content', () => {
    expect(rejected([{ name: A, bytes: new Uint8Array([0xef, 0xbb, 0xbf, 0x31]) }])).toEqual(['BYTE_ORDER_MARK']);
    expect(rejected([{ name: A, bytes: new Uint8Array([0x73, 0xc3, 0x28]) }])).toEqual(['INVALID_UTF8']);
    expect(rejected([file(A), file(B), file(C, 'select 2;')], HOLD_C)).toEqual(['HELD_HASH_MISMATCH']);
  });

  it('a held file that is missing, or whose content appears under another name', () => {
    expect(rejected([file(A), file(B)], HOLD_C)).toEqual(['HELD_FILE_MISSING']);
    expect(rejected([file(A), file(B), file(C), { name: D, bytes: FILES[2]!.bytes }], HOLD_C)).toEqual(['HELD_NAME_MISMATCH']);
  });

  it('bad names, the same file twice, two files with one number, a gap in the numbers, and no file at all', () => {
    expect(rejected([file(A), file('2_b.sql')])).toEqual(['INVALID_FILE_NAME']);
    expect(rejected([file(A), file('0002_B.sql')])).toEqual(['INVALID_FILE_NAME']);
    expect(rejected([file(A), file(A)])).toEqual(['DUPLICATE_FILE']);
    expect(rejected([file(A), file('0001_other.sql')])).toEqual(['DUPLICATE_NUMBER']);
    expect(rejected([file(A), file(C)])).toEqual(['MISSING_NUMBER']);
    expect(rejected([file(B), file(C)])).toEqual(['MISSING_NUMBER']); // numbers start at 0001
    expect(rejected([file('0000_x.sql'), file(A)])).toEqual(['INVALID_FILE_NAME']);
    expect(rejected([file('0000_x.sql')])).toEqual(['INVALID_FILE_NAME']);
    expect(rejected([])).toEqual(['NO_FILES']);
  });
});

describe('history that is rejected, also with stop-before (MIG-26)', () => {
  const rejected = (past: MigrationHistory) => codes(planMigrations(FILES, past, HOLD_C, { stopBeforeHeld: true }));

  it('a recorded name without a file, a name recorded twice, and a gap', () => {
    expect(rejected(history(A, '0002_other.sql'))).toContain('UNKNOWN_APPLIED');
    expect(rejected(history(A, A))).toEqual(['DUPLICATE_HISTORY']);
    expect(rejected(history(A, B, D))).toEqual(['OUT_OF_ORDER_HISTORY']);
    expect(rejected(history(B))).toEqual(['OUT_OF_ORDER_HISTORY']);
  });

  it('nothing recorded but objects present, and an answer that is not an explicit "no objects"', () => {
    expect(rejected({ applied: [], databaseHasObjects: true })).toEqual(['UNTRACKED_OBJECTS']);
    expect(rejected({ applied: [], databaseHasObjects: undefined as unknown as boolean })).toEqual(['UNTRACKED_OBJECTS']);
  });

  it('a rejected plan carries no list of files', () => {
    expect(planMigrations(FILES, history(B), [])).not.toHaveProperty('apply');
  });
});

describe("the repository's own migrations", () => {
  afterEach(() => {
    delete process.env.CI;
    delete process.env.LSC_APPLY_HELD;
  });

  it('are 0001 to 0071, pass every file check, and hold nothing since 2026-12-10', () => {
    expect(repository()).toHaveLength(71);
    expect(HELD_MIGRATIONS).toEqual([]);
    expect(names(planRepositoryMigrations(repository(), EMPTY))).toHaveLength(71);
  });

  it('MIG-18 / MIG-19 an empty database gets 0001 to 0071; one at 0039 gets 0040 and the later files; one at 0040 gets the later files; one at 0071 gets nothing', () => {
    expect(names(planRepositoryMigrations(repository(), upTo(39)))).toEqual([HELD_0040, ...AFTER_0040]);
    expect(names(planRepositoryMigrations(repository(), upTo(40)))).toEqual(AFTER_0040);
    expect(planRepositoryMigrations(repository(), upTo(71))).toEqual({ status: 'apply', apply: [] });
  });

  it('MIG-20 stop-before with nothing held is an ordinary plan', () => {
    expect(planRepositoryMigrations(repository(), EMPTY, { stopBeforeHeld: true })).toEqual(planRepositoryMigrations(repository(), EMPTY));
  });
});

/** The guard on a real file: tests hold 0040 again through extraHeld, which can only add a hold (ADR-018, 2026-12-10). */
describe('the guard on the repository, with 0040 held again through extraHeld', () => {
  const HOLD_0040 = { extraHeld: [{ name: HELD_0040, sha256: '018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98', reason: 'test' }] };

  afterEach(() => {
    delete process.env.CI;
    delete process.env.LSC_APPLY_HELD;
  });

  it('an empty database and one at 0039 are both refused because of 0040', () => {
    for (const past of [EMPTY, upTo(39), upTo(12)]) {
      expect(planRepositoryMigrations(repository(), past, HOLD_0040)).toEqual({ status: 'held_pending', held: HELD_0040 });
    }
  });

  it('stop-before plans 0001 to 0039 from empty and nothing at 0039', () => {
    const fromEmpty = planRepositoryMigrations(repository(), EMPTY, { ...HOLD_0040, stopBeforeHeld: true });
    expect(names(fromEmpty)).toHaveLength(39);
    expect(names(fromEmpty)).not.toContain(HELD_0040);
    expect(planRepositoryMigrations(repository(), upTo(39), { ...HOLD_0040, stopBeforeHeld: true })).toEqual({ status: 'stopped_before_held', apply: [], held: HELD_0040 });
  });

  it('a database that records 0040 is rejected, also with a later file', () => {
    expect(codes(planRepositoryMigrations(repository(), upTo(40), HOLD_0040))).toEqual(['HELD_RECORDED']);
    const later = [...repository(), file('0072_later.sql')];
    expect(codes(planRepositoryMigrations(later, upTo(40), { ...HOLD_0040, stopBeforeHeld: true }))).toEqual(['HELD_RECORDED']);
  });

  it('MIG-23 environment variables change nothing', () => {
    process.env.CI = 'true';
    process.env.LSC_APPLY_HELD = `${HELD_0040}:${HOLD_0040.extraHeld[0]!.sha256}`;
    expect(planRepositoryMigrations(repository(), upTo(39), HOLD_0040).status).toBe('held_pending');
  });

  it('another hash for 0040, a changed file or a removed file is rejected', () => {
    const forged = { extraHeld: [{ name: HELD_0040, sha256: 'f'.repeat(64), reason: 'forged' }] };
    expect(codes(planRepositoryMigrations(repository(), upTo(39), forged))).toContain('HELD_HASH_MISMATCH');
    const changed = repository().map((f) => (f.name === HELD_0040 ? { ...f, bytes: bytes('select 1;') } : f));
    expect(codes(planRepositoryMigrations(changed, upTo(39), { ...HOLD_0040, stopBeforeHeld: true }))).toContain('HELD_HASH_MISMATCH');
    const removed = repository().filter((f) => f.name !== HELD_0040);
    expect(codes(planRepositoryMigrations(removed, upTo(39), HOLD_0040))).toContain('HELD_FILE_MISSING');
    const renamed = repository().map((f) => (f.name === HELD_0040 ? { ...f, name: '0040_renamed.sql' } : f));
    expect(codes(planRepositoryMigrations(renamed, upTo(39), HOLD_0040))).toContain('HELD_NAME_MISMATCH');
  });

  it('extraHeld can only add: anything but an array adds nothing and lifts nothing', () => {
    for (const odd of [undefined, null, 'x', { length: 1 }]) {
      const plan = planRepositoryMigrations(repository(), upTo(39), { extraHeld: odd as never });
      expect(names(plan)).toEqual([HELD_0040, ...AFTER_0040]);
    }
    expect(planRepositoryMigrations(FILES, EMPTY, { extraHeld: HOLD_C }).status).toBe('held_pending');
  });
});
