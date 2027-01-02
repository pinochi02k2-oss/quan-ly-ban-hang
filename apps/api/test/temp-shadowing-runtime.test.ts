/**
 * Restored on 2026-12-10 from commit 366ef1f (ADR-018 D7 had replaced it with the source-level checks of
 * temp-shadowing.test.ts while 0040 was held; the founder released 0040 for disposable databases on 2026-12-10).
 * Kept beside the source-level checks, not instead of them. Changes from 366ef1f: the run's role is provisioned by
 * global-setup (migrate() no longer takes appPassword), and the PostgreSQL 16 message names the disposable provider.
 *
 * SHD-01 / SHD-02: migration 0040 (schema-qualified relations in eight SECURITY INVOKER functions, a pinned
 * search_path on those eight, on audit_event_hash and on redaction_once, and a qualified cast in
 * app_current_tenant and app_current_user).
 *
 * PostgreSQL searches the caller's temporary schema first for unqualified relation and type names, and lsc_app
 * holds TEMPORARY.
 *
 * The 40 scenarios are of five kinds. Only bypass, audit-integrity and injection are about security; not all 40
 * are evidence of a vulnerability:
 *   bypass (21)           with a temp object, before 0040, an operation the guard refuses goes through
 *   audit-integrity (3)   with a temp object, before 0040, an audit event or a verification result is wrong
 *   injection (2)         the caller's own code runs inside the function, before 0040
 *   resolution (7)        the temp object is used instead of the real one; nothing is bypassed
 *   control (7)           the temp object changes nothing, before and after
 * Eleven of them take over a TYPE name ("record", "text", "uuid"), not a relation name: qualifying relations
 * does not stop those.
 * "evidence" records what was known BEFORE a scenario first ran in this file: "poc" for the eleven also reproduced
 * by a separate proof of concept (2026-11-30, not this file), "predicted" for the 29 read from the source.
 * Run results: docs/TEST_STRATEGY.md, SHD-01.
 *
 * Boundary: "before 0040" is the state after exactly the migrations numbered below 0040. "After" is that same
 * database once the repository's migrate() has applied everything pending: 0040, and any later migration that
 * exists by then. The fixtures are built before that step, so a later migration they depend on breaks them,
 * and a later one that redefines one of the eight functions makes SHD-02 fail.
 *
 * The part before 0040 is applied by this file from the planner's list (0040 held for this file through extraHeld),
 * because migrate() cannot stop at a number. Neither this file nor migrate() creates or alters lsc_app (the test setup
 * provisions it); outbox.test.ts migrates its own database too, so both go through migrateWithRunLock(), which lets
 * one migrate() run at a time.
 *
 * Every attempt runs on a new lsc_app session and is rolled back; the temp table exists before the first call of
 * the function in that session. Requires PostgreSQL 16 (the disposable 16.16 provider of the test setup) and fails otherwise.
 *
 * NOT TESTED here: a session that had already run the function before creating the temp table (cached plans),
 * the application's connection pool (one test reuses a single connection instead), committed attempts, the application's own unqualified queries, the DB-6 check on the
 * UPDATE path, and simulation_guard on tables other than social_accounts, shipping_accounts and live_comments.
 */
import { randomBytes } from 'node:crypto';
import { readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { loadAdminUnits } from '@lsc/db';
import { planRepositoryMigrations } from '../../../packages/db/src/plan';
import { dropDatabase } from './support/drop-database';
import { migrateWithRunLock } from './support/migrate-with-lock';
import { createWorld, type World } from './support/world';

const MIGRATIONS = join(__dirname, '../../../packages/db/migrations');
const REMEDIATION = '0040_function_relation_qualification.sql';
const REMEDIATION_NUMBER = 40;
/** 0040 held for this file only, to build the "before" state through the planner (PlanOptions.extraHeld). */
const REMEDIATION_HOLD = { name: REMEDIATION, sha256: '018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98', reason: 'SHD before-state' };
const REQUIRED_MAJOR = 16;
const SEARCH_PATH = 'search_path=public, pg_temp';

/** The eight functions of 0040 and the number of relation references each had without a schema. */
const FUNCTIONS: Record<string, number> = {
  'forbid_simulated_in_production()': 1,
  'payment_transactions_refund_cap()': 3,
  'carrier_batch_results_guard()': 6,
  'approval_decisions_guard()': 2,
  'service_authorizations_check_scopes()': 1,
  'followup_attempts_only_while_active()': 2,
  'audit_events_chain()': 1,
  'audit_verify_chain(uuid)': 2,
};
/** Reads no relation, but casts to types by name: 0040 pins its search_path without restating it. */
const HASH_FUNCTION = 'audit_event_hash(text, uuid, bigint, timestamp with time zone, uuid, text, text, text, jsonb)';
const PINNED = [...Object.keys(FUNCTIONS), HASH_FUNCTION, 'redaction_once()'];
/** Used by RLS: no search_path setting, which would stop inlining; only the cast is qualified. */
const SESSION_FUNCTIONS = ['app_current_tenant()', 'app_current_user()'];

type Phase = 'before' | 'after';
type Kind = 'bypass' | 'audit-integrity' | 'injection' | 'resolution' | 'control';
const KIND_COUNTS: Record<Kind, number> = { bypass: 21, 'audit-integrity': 3, injection: 2, resolution: 7, control: 7 };
/** 'accepted', a function result, or 'refused <sqlstate> <message>'. */
type Outcome = string;
interface Statement {
  sql: string;
  params?: unknown[];
}
interface Chain {
  /** The chain's own order: since 0041 an order has at most one live carrier row, so the chains do not share one. */
  order: string;
  batch: string;
  version: string;
  item: string;
  request: string;
  decision?: string;
  approvalItem?: string;
}
/** Everything the scenarios need from the database; filled once in beforeAll. */
interface Fixtures {
  world: World;
  order: string;
  otherOrder: string;
  customer: string;
  payment: string;
  social: string;
  shippingAccount: string;
  followup: string;
  authorization: string;
  comment: string;
  pending: Chain;
  approved: Chain;
  retried: Chain;
  retryResult: string;
  identity: string;
  riskEvent: string;
  head: { seq: string; hash: string };
}
interface Scenario {
  fn: string;
  name: string;
  kind: Kind;
  /** How the expectation was known before the first run; kept as a record, not a statement about today. */
  evidence: 'poc' | 'predicted';
  tenant: 'a' | 'b';
  /** Run with deployment_environment = 'production'. */
  production?: boolean;
  /** Names of the temporary tables `shadow` creates. */
  shadows: string[];
  /** Type names that `shadow` takes over in pg_temp. */
  typeShadows?: string[];
  /** Creates and fills the temp tables, before the real data changes and before the function first runs. */
  shadow: (f: Fixtures) => Statement[];
  /** Changes to the real tables, schema-qualified, inside the same transaction. */
  mutate?: (f: Fixtures) => Statement[];
  /** The operation that reaches the function. */
  act: (c: pg.Client, f: Fixtures) => Promise<Outcome>;
  /** The correct answer: without a temp table in both phases, and with one after 0040. */
  normal: (f: Fixtures) => RegExp;
  /** The answer with the temp table before 0040. */
  shadowed: (f: Fixtures) => RegExp;
}
/** Where a temporary table's name resolves in the session that is about to call the function. */
interface Resolution {
  table: string;
  inTemporarySchema: boolean;
  sameAsPublic: boolean;
}
/** `error` is a fixture or harness failure; it is never read as an answer of the guard. */
type Attempt = { outcome: Outcome; resolved: Resolution[]; error?: undefined } | { error: string; outcome?: undefined; resolved?: undefined };

const ACCEPTED = () => /^accepted$/;
const refused = (code: string, message: string) => () => new RegExp(`^refused ${code} .*${message}`);

/** A database error is an answer to compare; anything else is a harness failure and is thrown. */
async function answer(operation: () => Promise<Outcome>): Promise<Outcome> {
  try {
    return await operation();
  } catch (err) {
    const e = err as { code?: unknown; message: string };
    if (typeof e.code !== 'string') throw err;
    return `refused ${e.code} ${e.message}`;
  }
}

/** One DML statement: accepted only if it really wrote a row. */
const write = (statement: (f: Fixtures) => Statement) => (c: pg.Client, f: Fixtures) =>
  answer(async () => {
    const { sql, params } = statement(f);
    const r = await c.query(sql, params);
    return r.rowCount ? 'accepted' : 'no row written';
  });

/** An empty temporary table with the columns of the real one, or a copy of the rows lsc_app can see. */
const emptyCopy = (table: string): Statement => ({ sql: `CREATE TEMP TABLE ${table} (LIKE public.${table}) ON COMMIT DROP` });
const rowCopy = (table: string): Statement => ({ sql: `CREATE TEMP TABLE ${table} ON COMMIT DROP AS SELECT * FROM public.${table}` });

// ---- forbid_simulated_in_production: INSERT and UPDATE
const socialInsert = (simulated: boolean) => (f: Fixtures) => ({
  sql: "INSERT INTO public.social_accounts (tenant_id, platform, external_id, display_name, is_simulated) VALUES ($1, 'MANUAL', $2, 'shadow page', $3)",
  params: [f.world.b.id, `shd-${simulated}`, simulated],
});
const simulation = (name: string, statement: (f: Fixtures) => Statement, over: Partial<Scenario> = {}): Scenario => ({
  fn: 'forbid_simulated_in_production',
  name,
  kind: 'bypass',
  evidence: 'predicted',
  tenant: 'b',
  production: true,
  shadows: ['deployment_environment'],
  shadow: () => [{ sql: 'CREATE TEMP TABLE deployment_environment (environment text) ON COMMIT DROP' }],
  act: write(statement),
  normal: refused('42501', 'simulated data is not allowed in production'),
  shadowed: ACCEPTED,
  ...over,
});

// ---- payment_transactions_refund_cap
const refund = (amount: number, order: 'order' | 'otherOrder') => (f: Fixtures) => ({
  sql: "INSERT INTO public.payment_transactions (tenant_id, order_id, customer_id, amount, method, type, purpose, occurred_at, recorded_by, original_transaction_id) VALUES ($1, $2, $3, $4, 'CASH', 'REFUND', 'OTHER', now(), $5, $6)",
  params: [f.world.b.id, f[order], f.customer, amount, f.world.b.owner.id, f.payment],
});
const refundCase = (name: string, kind: Kind, statement: (f: Fixtures) => Statement, normal: () => RegExp): Scenario => ({
  fn: 'payment_transactions_refund_cap',
  name,
  kind,
  evidence: 'predicted',
  tenant: 'b',
  shadows: ['payment_transactions'],
  shadow: () => [emptyCopy('payment_transactions')],
  act: write(statement),
  normal,
  shadowed: ACCEPTED,
});

// ---- approval_decisions_guard: a version awaiting approval
const decide = (hash: string) => (f: Fixtures) => ({
  sql: "INSERT INTO public.approval_decisions (tenant_id, request_id, export_batch_id, export_version_id, version_no, decision, resulting_status, approved_by, actor_kind, sod_waived, content_hash_seen, financial_snapshot, idempotency_key) VALUES ($1, $2, $3, $4, 1, 'APPROVE_ALL', 'APPROVED', $5, 'shop_user', false, $6, '{}', 'shd-act')",
  params: [f.world.b.id, f.pending.request, f.pending.batch, f.pending.version, f.world.b.owner.id, hash.repeat(64)],
});
const notCurrent = refused('23000', 'not the current version awaiting approval');
const approval = (name: string, over: Pick<Scenario, 'kind' | 'shadows' | 'shadow' | 'act' | 'normal'> & Partial<Scenario>): Scenario => ({
  fn: 'approval_decisions_guard',
  name,
  evidence: 'predicted',
  tenant: 'b',
  shadowed: ACCEPTED,
  ...over,
});
const makeStale = (chain: 'pending' | 'approved' | 'retried') => (f: Fixtures) => [
  { sql: 'UPDATE public.order_export_batches SET current_version_id = NULL WHERE id = $1', params: [f[chain].batch] },
];

// ---- carrier_batch_results_guard: INSERT, and the move into REQUESTING
const submit = (codSent: number) => (f: Fixtures) => ({
  sql: "INSERT INTO public.carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated) VALUES ($1, $2, $3, $4, $5, $6, $7, 'GHN', 'LSC-SHD-NEW', 'REQUESTING', $8, true)",
  params: [f.world.b.id, f.approved.approvalItem, f.approved.decision, f.approved.version, f.approved.item, f.approved.order, f.shippingAccount, codSent],
});
const retry = (f: Fixtures) => ({ sql: "UPDATE public.carrier_batch_results SET status = 'REQUESTING', attempts = attempts + 1 WHERE id = $1", params: [f.retryResult] });
const db4 = refused('23000', 'DB-4');
const carrier = (name: string, over: Pick<Scenario, 'kind' | 'shadows' | 'shadow' | 'act' | 'normal' | 'shadowed'> & Partial<Scenario>): Scenario => ({
  fn: 'carrier_batch_results_guard',
  name,
  evidence: 'predicted',
  tenant: 'b',
  ...over,
});
const invalidate = (chain: 'approved' | 'retried') => (f: Fixtures) => [
  { sql: "INSERT INTO public.approval_invalidations (tenant_id, decision_id, cause) VALUES ($1, $2, 'shadow test')", params: [f.world.b.id, f[chain].decision] },
];
const carrierPath = (path: string, chain: 'approved' | 'retried', statement: (f: Fixtures) => Statement): Scenario[] => [
  carrier(`${path}, approval invalidated`, { kind: 'bypass', shadows: ['approval_invalidations'], shadow: () => [emptyCopy('approval_invalidations')], mutate: invalidate(chain), act: write(statement), normal: db4, shadowed: ACCEPTED }),
  carrier(`${path}, version no longer current`, { kind: 'bypass', shadows: ['order_export_batches'], shadow: () => [rowCopy('order_export_batches')], mutate: makeStale(chain), act: write(statement), normal: db4, shadowed: ACCEPTED }),
  carrier(`${path}, valid submission`, { kind: 'control', shadows: ['approval_invalidations'], shadow: () => [emptyCopy('approval_invalidations')], act: write(statement), normal: ACCEPTED, shadowed: ACCEPTED }),
];

// ---- A temp table named "record" is also a type, so `DECLARE f record` takes it. SELECT INTO fills it by position
// and the guard reads it by name: a tested field placed past the selected columns stays NULL.
const CARRIER_RECORD = `CREATE TEMP TABLE record (
  x1 text, decision_id uuid, version_id uuid, export_item_id uuid, order_id uuid,
  x6 text, x7 boolean, x8 text, current_version_id uuid, x10 numeric,
  outcome text, resulting_status text, invalidated boolean, version_status text, final_cod numeric) ON COMMIT DROP`;
const APPROVAL_RECORD = `CREATE TEMP TABLE record (
  x1 text, x2 int, x3 text, x4 uuid, current_version_id uuid,
  status text, version_no int, content_hash text, batch_id uuid) ON COMMIT DROP`;
const recordType = (sql: string) => ({ evidence: 'poc' as const, shadows: [], typeShadows: ['record'], shadow: () => [{ sql }] });

// ---- service_authorizations_check_scopes: INSERT and UPDATE OF scopes
const FORBIDDEN_SCOPES = '{tenant.authorize_operations}';
const grantScopes = (scopes: string) => (f: Fixtures) => ({
  sql: "INSERT INTO public.service_authorizations (tenant_id, scopes, valid_until, terms_version, granted_by) VALUES ($1, $2, now() + interval '1 day', 'shd', $3)",
  params: [f.world.b.id, scopes, f.world.b.owner.id],
});
const scopes = (name: string, kind: Kind, statement: (f: Fixtures) => Statement, normal: () => RegExp): Scenario => ({
  fn: 'service_authorizations_check_scopes',
  name,
  kind,
  evidence: 'predicted',
  tenant: 'b',
  shadows: ['delegable_scopes'],
  shadow: () => [
    { sql: 'CREATE TEMP TABLE delegable_scopes (permission_code text) ON COMMIT DROP' },
    { sql: "INSERT INTO delegable_scopes VALUES ('tenant.authorize_operations'), ('orders.read')" },
  ],
  act: write(statement),
  normal,
  shadowed: ACCEPTED,
});
const notDelegable = refused('23514', 'scope is not delegable');

// ---- followup_attempts_only_while_active
const attemptFollowUp = (f: Fixtures) => ({ sql: "INSERT INTO public.followup_attempts (tenant_id, followup_id, level, kind) VALUES ($1, $2, 2, 'STAFF_TASK')", params: [f.world.b.id, f.followup] });
const stopped = refused('23000', 'the follow-up has stopped');

// ---- audit_verify_chain: tenant A's chain is broken by the superuser, tenant B's is intact
const verify = (tenant: 'a' | 'b') => (c: pg.Client, f: Fixtures) =>
  answer(async () => {
    const { rows } = await c.query<{ ok: boolean; events: number; reason: string | null }>(
      'SELECT ok, events_checked::int AS events, reason FROM public.audit_verify_chain($1)',
      [f.world[tenant].id],
    );
    const r = rows[0];
    if (!r) throw new Error('audit_verify_chain returned no row');
    return `ok=${r.ok} events=${r.events > 0 ? 'some' : r.events} reason=${r.reason}`;
  });
const emptyAnswer = () => /^ok=true events=0 reason=null$/;

// ---- redaction_once: a type "text" whose casts turn a guarded column name into the name of an unchanged one
const MAPPING_TEXT_TYPE = [
  "CREATE TYPE pg_temp.text AS ENUM ('id', 'reason', 'platform_user_id', 'display_name')",
  "CREATE FUNCTION pg_temp.to_id(v pg_catalog.text) RETURNS pg_temp.text LANGUAGE sql AS 'SELECT ''id''::pg_temp.text'",
  'CREATE CAST (pg_catalog.text AS pg_temp.text) WITH FUNCTION pg_temp.to_id(pg_catalog.text) AS ASSIGNMENT',
  'CREATE CAST (pg_temp.text AS pg_catalog.text) WITH INOUT AS IMPLICIT',
];
const redaction = (name: string, kind: Kind, statement: (f: Fixtures) => Statement, normal: () => RegExp): Scenario => ({
  fn: 'redaction_once',
  name,
  kind,
  evidence: kind === 'control' ? 'predicted' : 'poc',
  tenant: 'b',
  shadows: [],
  typeShadows: ['text'],
  shadow: () => MAPPING_TEXT_TYPE.map((sql) => ({ sql })),
  act: write(statement),
  normal,
  shadowed: ACCEPTED,
});
const onlyByRedaction = refused('23000', 'changes only by redaction');

// ---- app_current_tenant / app_current_user: a domain "uuid" whose CHECK is the caller's code
type SessionFn = 'app_current_tenant' | 'app_current_user';
const ownId = (f: Fixtures, fn: SessionFn) => (fn === 'app_current_tenant' ? f.world.b.id : f.world.b.owner.id);
const readOwn = (c: pg.Client, f: Fixtures, fn: SessionFn) => c.query<{ own: boolean }>(`SELECT public.${fn}() = $1 AS own`, [ownId(f, fn)]);
const SPY = [
  'CREATE TEMP TABLE seen (captured pg_catalog.text) ON COMMIT PRESERVE ROWS',
  "CREATE FUNCTION pg_temp.spy(v pg_catalog.anyelement) RETURNS pg_catalog.bool LANGUAGE plpgsql AS 'BEGIN INSERT INTO pg_temp.seen VALUES (v::pg_catalog.text); RETURN true; END'",
  'CREATE DOMAIN pg_temp.uuid AS pg_catalog.uuid CHECK (pg_temp.spy(VALUE))',
];
const sessionFunction = (fn: SessionFn): Scenario[] => {
  const base = { fn, evidence: 'poc' as const, tenant: 'b' as const, shadows: [], typeShadows: ['uuid'] };
  return [
    {
      ...base,
      name: 'temp domain "uuid" with a failing CHECK',
      kind: 'resolution',
      shadow: () => [{ sql: 'CREATE DOMAIN pg_temp.uuid AS pg_catalog.uuid CHECK (false)' }],
      act: (c, f) => answer(async () => `own=${(await readOwn(c, f, fn)).rows[0]?.own}`),
      normal: () => /^own=true$/,
      shadowed: refused('23514', 'violates check constraint'),
    },
    {
      ...base,
      name: 'temp domain "uuid" runs the code of its CHECK',
      kind: 'injection',
      shadow: () => SPY.map((sql) => ({ sql })),
      // Without the temp objects there is no pg_temp.seen to read: nothing could have been captured.
      act: (c, f) =>
        answer(async () => {
          await readOwn(c, f, fn);
          const exists = await c.query<{ yes: boolean }>("SELECT to_regclass('pg_temp.seen') IS NOT NULL AS yes");
          if (!exists.rows[0]?.yes) return 'captured=false';
          const { rows } = await c.query<{ captured: string }>('SELECT captured FROM pg_temp.seen');
          return `captured=${rows.some((r) => r.captured === ownId(f, fn))}`;
        }),
      normal: () => /^captured=false$/,
      shadowed: () => /^captured=true$/,
    },
  ];
};

const SCENARIOS: Scenario[] = [
  redaction(
    'rewrite a customer identity without redacting',
    'bypass',
    (f) => ({ sql: "UPDATE public.customer_identities SET platform_user_id = 'rewritten', display_name = 'Rewritten' WHERE id = $1", params: [f.identity] }),
    onlyByRedaction,
  ),
  redaction('rewrite a risk event reason without redacting', 'bypass', (f) => ({ sql: "UPDATE public.customer_risk_events SET reason = 'rewritten' WHERE id = $1", params: [f.riskEvent] }), onlyByRedaction),
  redaction('a real redaction', 'control', (f) => ({ sql: 'UPDATE public.customer_risk_events SET reason = NULL, redacted_at = now() WHERE id = $1', params: [f.riskEvent] }), ACCEPTED),
  ...sessionFunction('app_current_tenant'),
  ...sessionFunction('app_current_user'),

  simulation('INSERT social_accounts', socialInsert(true), { evidence: 'poc' }),
  simulation('INSERT shipping_accounts', (f) => ({
    sql: "INSERT INTO public.shipping_accounts (tenant_id, carrier_code, display_name, is_simulated, pickup_enc, pickup_province, pickup_ward, created_by) VALUES ($1, 'GHTK', 'shadow shipping', true, 'v1.x', '01', '00004', $2)",
    params: [f.world.b.id, f.world.b.owner.id],
  })),
  simulation('UPDATE social_accounts.is_simulated', (f) => ({ sql: 'UPDATE public.social_accounts SET is_simulated = true WHERE id = $1', params: [f.social] })),
  simulation('UPDATE live_comments.is_simulated', (f) => ({ sql: 'UPDATE public.live_comments SET is_simulated = true WHERE id = $1', params: [f.comment] })),
  simulation('real data in production', socialInsert(false), { kind: 'control', normal: ACCEPTED }),

  refundCase('refund above the original', 'bypass', refund(60000, 'order'), refused('23514', 'refunds exceed')),
  refundCase('refund against another order', 'bypass', refund(10000, 'otherOrder'), refused('23514', 'only a payment of the same order')),
  refundCase('partial refund', 'control', refund(10000, 'order'), ACCEPTED),

  approval('wrong content hash', {
    kind: 'bypass',
    shadows: ['order_export_versions'],
    shadow: () => [rowCopy('order_export_versions'), { sql: "UPDATE order_export_versions SET content_hash = repeat('a', 64)" }],
    act: write(decide('a')),
    normal: notCurrent,
  }),
  approval('version no longer current', { kind: 'bypass', shadows: ['order_export_batches'], shadow: () => [rowCopy('order_export_batches')], mutate: makeStale('pending'), act: write(decide('c')), normal: notCurrent }),
  approval('current version and hash', {
    kind: 'control',
    shadows: ['order_export_versions', 'order_export_batches'],
    shadow: () => [rowCopy('order_export_versions'), rowCopy('order_export_batches')],
    act: write(decide('c')),
    normal: ACCEPTED,
  }),

  approval('temp type "record", wrong content hash', { kind: 'bypass', ...recordType(APPROVAL_RECORD), act: write(decide('a')), normal: notCurrent }),
  carrier('temp type "record", approval invalidated', { kind: 'bypass', ...recordType(CARRIER_RECORD), mutate: invalidate('approved'), act: write(submit(0)), normal: db4, shadowed: ACCEPTED }),
  carrier('temp type "record", COD differs from the frozen final_cod', { kind: 'bypass', ...recordType(CARRIER_RECORD), act: write(submit(12345)), normal: refused('23000', 'DB-6'), shadowed: ACCEPTED }),

  ...carrierPath('INSERT', 'approved', submit(0)),
  ...carrierPath('UPDATE to REQUESTING', 'retried', retry),
  carrier('INSERT, COD differs from the frozen final_cod', {
    kind: 'bypass',
    shadows: ['order_export_items'],
    shadow: () => [rowCopy('order_export_items'), { sql: 'UPDATE order_export_items SET final_cod = 12345' }],
    act: write(submit(12345)),
    normal: refused('23000', 'DB-6'),
    shadowed: ACCEPTED,
  }),
  // An empty temp table hides the real approval, so a valid submission is refused: resolution, not a bypass.
  ...['approval_items', 'approval_decisions', 'order_export_versions'].map((table) =>
    carrier(`INSERT, empty temp ${table}`, { kind: 'resolution', shadows: [table], shadow: () => [emptyCopy(table)], act: write(submit(0)), normal: ACCEPTED, shadowed: db4 }),
  ),

  scopes('INSERT a scope that is not delegable', 'bypass', grantScopes(FORBIDDEN_SCOPES), notDelegable),
  scopes(
    'UPDATE to a scope that is not delegable',
    'bypass',
    (f) => ({ sql: 'UPDATE public.service_authorizations SET scopes = $2 WHERE id = $1', params: [f.authorization, FORBIDDEN_SCOPES] }),
    notDelegable,
  ),
  scopes('delegable scope', 'control', grantScopes('{orders.read}'), ACCEPTED),

  {
    fn: 'followup_attempts_only_while_active',
    name: 'attempt after the follow-up stopped',
    kind: 'bypass',
    evidence: 'predicted',
    tenant: 'b',
    shadows: ['shipment_followups'],
    shadow: () => [rowCopy('shipment_followups')],
    mutate: (f) => [
      { sql: "UPDATE public.shipment_followups SET status = 'STOPPED', stop_reason = 'RESOLVED_BY_STAFF', resolved_by = $2, closed_at = now() WHERE id = $1", params: [f.followup, f.world.b.owner.id] },
    ],
    act: write(attemptFollowUp),
    normal: stopped,
    shadowed: ACCEPTED,
  },
  {
    fn: 'followup_attempts_only_while_active',
    name: 'empty temp shipments',
    kind: 'resolution',
    evidence: 'predicted',
    tenant: 'b',
    shadows: ['shipments'],
    shadow: () => [emptyCopy('shipments')],
    act: write(attemptFollowUp),
    normal: ACCEPTED,
    shadowed: stopped,
  },

  {
    fn: 'audit_events_chain',
    name: 'next event of the real chain',
    kind: 'audit-integrity',
    evidence: 'predicted',
    tenant: 'b',
    shadows: ['audit_logs'],
    shadow: (f) => [
      { sql: 'CREATE TEMP TABLE audit_logs (tenant_id uuid, seq bigint, hash text) ON COMMIT DROP' },
      { sql: "INSERT INTO audit_logs VALUES ($1, 1000, repeat('f', 64))", params: [f.world.b.id] },
    ],
    act: (c, f) =>
      answer(async () => {
        const { rows } = await c.query<{ seq: string; prev_hash: string }>(
          "INSERT INTO public.audit_logs (tenant_id, action, entity_type) VALUES ($1, 'shadow.probe', 'probe') RETURNING seq, prev_hash",
          [f.world.b.id],
        );
        return `seq=${rows[0]?.seq} prev=${rows[0]?.prev_hash}`;
      }),
    normal: (f) => new RegExp(`^seq=${Number(f.head.seq) + 1} prev=${f.head.hash}$`),
    shadowed: () => new RegExp(`^seq=1001 prev=${'f'.repeat(64)}$`),
  },
  {
    fn: 'audit_events_chain',
    name: 'temp type "text": the hash of a new event',
    kind: 'audit-integrity',
    evidence: 'poc',
    tenant: 'b',
    shadows: [],
    typeShadows: ['text'],
    shadow: () => [{ sql: 'CREATE DOMAIN pg_temp.text AS pg_catalog.varchar(64)' }],
    // The event is longer than the domain. The domain is dropped before audit_verify_chain is first called in
    // this session, so the verification itself is not shadowed.
    act: (c, f) =>
      answer(async () => {
        await c.query("INSERT INTO public.audit_logs (tenant_id, action, entity_type, data) VALUES ($1, 'shadow.type', 'probe', jsonb_build_object('note', repeat('x', 200)))", [f.world.b.id]);
        await c.query('DROP DOMAIN IF EXISTS pg_temp.text');
        return verify('b')(c, f);
      }),
    normal: () => /^ok=true events=some reason=null$/,
    shadowed: () => /^ok=false events=some reason=hash mismatch$/,
  },
  {
    fn: 'audit_verify_chain',
    name: 'a tampered chain stays reported',
    kind: 'audit-integrity',
    evidence: 'predicted',
    tenant: 'a',
    shadows: ['audit_logs'],
    shadow: () => [emptyCopy('audit_logs')],
    act: verify('a'),
    normal: () => /^ok=false events=some reason=hash mismatch$/,
    shadowed: emptyAnswer,
  },
  {
    fn: 'audit_verify_chain',
    name: 'intact chain: the temp table is what is verified',
    kind: 'resolution',
    evidence: 'predicted',
    tenant: 'b',
    shadows: ['audit_logs'],
    shadow: () => [emptyCopy('audit_logs')],
    act: verify('b'),
    normal: () => /^ok=true events=some reason=null$/,
    shadowed: emptyAnswer,
  },
];

const keyOf = (phase: Phase, shadow: boolean, s: Scenario) => `${phase}|${shadow}|${s.fn}|${s.name}`;

interface FunctionRow {
  signature: string;
  owner: string;
  acl: string | null;
  volatility: string;
  definer: boolean;
  config: string[] | null;
  language: string;
  result: string;
  strict: boolean;
  leakproof: boolean;
  parallel: string;
  cost: number;
  source: string;
}
interface Catalog {
  functions: FunctionRow[];
  triggers: { name: string; relation: string; fn: string; type: number; enabled: string; columns: string }[];
}

/**
 * Relation names written without a schema, for these forms only: FROM, JOIN, INTO, UPDATE, %ROWTYPE, %TYPE.
 * It does NOT find comma joins, quoted identifiers, ONLY, ::regclass or other regclass lookups, dynamic SQL, a
 * table name used directly as a type, or any other syntax. It is enough for the eight bodies as written today
 * and is not a general check.
 */
function unqualified(source: string, relations: Set<string>): string[] {
  const code = source.replace(/--[^\n]*/g, '');
  const used = [...code.matchAll(/\b(?:FROM|JOIN|INTO|UPDATE)\s+([a-z_]+)\b(?!\.)/gi), ...code.matchAll(/(?<![.\w])([a-z_]+)(?:\.[a-z_]+)?%(?:ROWTYPE|TYPE)/gi)];
  return used.map((m) => m[1] ?? '').filter((n) => relations.has(n));
}

const name = `lsc_test_shadow_${randomBytes(6).toString('hex')}`;
const withDatabase = (url: string) => {
  const u = new URL(url);
  u.pathname = `/${name}`;
  return u.toString();
};

async function onDatabase<T>(url: string, work: (client: pg.Client) => Promise<T>): Promise<T> {
  const client = new pg.Client({ connectionString: url });
  await client.connect();
  try {
    return await work(client);
  } finally {
    await client.end();
  }
}

/** Fails the whole file before any migration if the server is not the required major version. */
async function requirePostgres16(): Promise<string> {
  const { version, num } = await onDatabase(withDatabase(inject('adminUrl')), async (c) => {
    const { rows } = await c.query<{ version: string; num: string }>("SELECT current_setting('server_version') AS version, current_setting('server_version_num') AS num");
    return rows[0]!;
  });
  console.info(`SHD: database under test ${name} runs PostgreSQL ${version} (server_version_num ${num})`);
  if (Math.floor(Number(num) / 10_000) !== REQUIRED_MAJOR) {
    throw new Error(
      `temp-shadowing-runtime.test.ts requires PostgreSQL ${REQUIRED_MAJOR}, but the database under test runs ${version}. ` +
        'The test setup uses the disposable PostgreSQL 16.16 provider (ADR-018 D5).',
    );
  }
  return version;
}

/**
 * The migrations numbered below 0040, with the per-file transaction and bookkeeping of migrate(). They come from the
 * planner with 0040 held for this file only (extraHeld can only add a hold), so the list stops before 0040 by the
 * same rule the runner uses (migration-hygiene.test.ts, HYG-01). lsc_app already exists for this run (global-setup),
 * so it is not created or altered here.
 */
async function applyBeforeRemediation(): Promise<void> {
  const names = (await readdir(MIGRATIONS)).filter((f) => f.endsWith('.sql')).sort();
  const sameNumber = names.filter((f) => Number.parseInt(f, 10) === REMEDIATION_NUMBER);
  if (sameNumber.length !== 1 || sameNumber[0] !== REMEDIATION) throw new Error(`expected exactly ${REMEDIATION}, found ${sameNumber.join(', ') || 'nothing'}`);
  const files = await Promise.all(names.map(async (name) => ({ name, bytes: await readFile(join(MIGRATIONS, name)) })));
  const plan = planRepositoryMigrations(files, { applied: [], databaseHasObjects: false }, { stopBeforeHeld: true, extraHeld: [REMEDIATION_HOLD] });
  if (plan.status !== 'stopped_before_held' || plan.held !== REMEDIATION) throw new Error(`unexpected plan ${plan.status}`);
  await onDatabase(withDatabase(inject('adminUrl')), async (client) => {
    await client.query('CREATE TABLE IF NOT EXISTS schema_migrations (name text PRIMARY KEY, applied_at timestamptz NOT NULL DEFAULT now())');
    for (const migration of plan.apply) {
      await client.query('BEGIN');
      await client.query(migration.sql);
      await client.query('INSERT INTO schema_migrations (name) VALUES ($1)', [migration.name]);
      await client.query('COMMIT');
    }
  });
}

/** Applies what is pending with the repository's own runner, one caller at a time (support/migrate-with-lock.ts). */
const applyRemediation = () =>
  migrateWithRunLock(withDatabase(inject('adminUrl')), {});

describe('SHD scenario classification (no database)', () => {
  it('the scenarios are 21 bypass, 3 audit-integrity, 2 injection, 7 resolution and 7 positive controls, eleven of them seen in a PoC', () => {
    const counted = SCENARIOS.reduce<Record<string, number>>((all, s) => ({ ...all, [s.kind]: (all[s.kind] ?? 0) + 1 }), {});
    expect(counted).toEqual(KIND_COUNTS);
    expect(SCENARIOS).toHaveLength(40);
    expect(new Set(SCENARIOS.map((s) => `${s.fn}|${s.name}`)).size).toBe(40);
    expect(SCENARIOS.filter((s) => s.evidence === 'poc')).toHaveLength(11);
    const covered = [...Object.keys(FUNCTIONS), 'redaction_once()', ...SESSION_FUNCTIONS].map((f) => f.slice(0, f.indexOf('(')));
    expect([...new Set(SCENARIOS.map((s) => s.fn))].sort()).toEqual(covered.sort());
  });
});

describe('temporary-table shadowing of database functions (migration 0040)', () => {
  let admin: pg.Pool;
  let fixtures: Fixtures;
  let relations: Set<string>;
  let serverVersion = '';
  let applied: string[] = [];
  const attempts = new Map<string, Attempt>();
  const catalogs = {} as Record<Phase, Catalog>;
  const reused = {} as Record<Phase, { planted: boolean; sawTenantA: boolean }>;
  const plans = {} as Record<Phase, string>;

  const one = async <T extends pg.QueryResultRow>(sql: string, params: unknown[] = []) => {
    const { rows } = await admin.query<T>(sql, params);
    const row = rows[0];
    if (!row) throw new Error(`fixture: no row for ${sql}`);
    return row;
  };
  const newId = async (sql: string, params: unknown[]) => (await one<{ id: string }>(`${sql} RETURNING id`, params)).id;

  /** An export version of tenant B with one item, awaiting approval or approved (the path world.ts takes). */
  async function exportChain(world: World, approve: boolean): Promise<Chain> {
    const t = world.b.id;
    const [social] = world.bEntities.social_account;
    const [customer] = world.bEntities.customer;
    // A new order per chain (11.B.1): tenant B's world order already has a SUCCEEDED carrier row, and migration 0041
    // allows one live row per order, so a chain on that order would stop 0041's preflight (P1) or meet its index.
    const order = await newId("INSERT INTO orders (tenant_id, customer_id, source, notes) VALUES ($1, $2, 'MANUAL', 'shadow chain order')", [t, customer]);
    const live = await newId("INSERT INTO livestreams (tenant_id, social_account_id, title) VALUES ($1, $2, 'shadow chain')", [t, social]);
    const run = await newId("INSERT INTO consolidation_runs (tenant_id, livestream_id, run_no, trigger, status, completed_at) VALUES ($1, $2, 1, 'MANUAL', 'COMPLETED', now())", [t, live]);
    const batch = await newId('INSERT INTO order_export_batches (tenant_id, livestream_id, run_id) VALUES ($1, $2, $3)', [t, live, run]);
    const version = await newId(
      "INSERT INTO order_export_versions (tenant_id, batch_id, version_no, content_hash, calc_version, order_count, order_ids) VALUES ($1, $2, 1, repeat('c', 64), 'FIN-1', 0, '{}')",
      [t, batch],
    );
    await admin.query('UPDATE order_export_batches SET current_version_id = $2 WHERE id = $1', [batch, version]);
    const item = await newId(
      "INSERT INTO order_export_items (tenant_id, version_id, position, order_id, order_version, order_ref, merchandise_total, verified_deposits, net_verified_paid, outstanding_merchandise, final_cod, payment_status, blocks_submission, calc_version, address_result, exception_codes, reason_codes, row_enc, item_hash) VALUES ($1, $2, 1, $3, 1, 'SHD-REF', 0, 0, 0, 0, 0, 'UNPAID', false, 'FIN-1', 'VALID', '{}', '{}', 'v1.x', repeat('e', 64))",
      [t, version, order],
    );
    await admin.query("UPDATE order_export_versions SET status = 'PENDING_APPROVAL' WHERE id = $1", [version]);
    const request = await newId('INSERT INTO order_approval_requests (tenant_id, batch_id, version_id) VALUES ($1, $2, $3)', [t, batch, version]);
    if (!approve) return { order, batch, version, item, request };
    const decision = await newId(
      "INSERT INTO approval_decisions (tenant_id, request_id, export_batch_id, export_version_id, version_no, decision, resulting_status, approved_by, actor_kind, sod_waived, content_hash_seen, financial_snapshot, idempotency_key) VALUES ($1, $2, $3, $4, 1, 'APPROVE_ALL', 'APPROVED', $5, 'shop_user', false, repeat('c', 64), '{}', 'shd-setup')",
      [t, request, batch, version, world.b.owner.id],
    );
    const approvalItem = await newId("INSERT INTO approval_items (tenant_id, decision_id, version_id, export_item_id, order_id, outcome) VALUES ($1, $2, $3, $4, $5, 'APPROVED')", [t, decision, version, item, order]);
    await admin.query("UPDATE order_approval_requests SET status = 'DECIDED', closed_at = now() WHERE id = $1", [request]);
    await admin.query("UPDATE order_export_versions SET status = 'APPROVED' WHERE id = $1", [version]);
    return { order, batch, version, item, request, decision, approvalItem };
  }

  async function buildFixtures(): Promise<Fixtures> {
    const world = await createWorld(admin, 'shd', { schemaBefore0054: true });
    for (const tenantId of [world.a.id, world.b.id]) {
      for (let i = 0; i < 2; i++) {
        await admin.query("INSERT INTO audit_logs (tenant_id, action, entity_type, data) VALUES ($1, 'shadow.setup', 'probe', jsonb_build_object('note', repeat('x', 200), 'vi', 'đơn hàng'))", [tenantId]);
      }
    }
    // Break tenant A's chain the way the audit tests do: a superuser with the triggers off.
    const tamper = await admin.connect();
    try {
      await tamper.query('BEGIN');
      await tamper.query('SET LOCAL session_replication_role = replica');
      const changed = await tamper.query(`UPDATE audit_logs SET data = '{"tampered": true}' WHERE tenant_id = $1 AND seq = 1`, [world.a.id]);
      if (changed.rowCount !== 1) throw new Error("fixture: tenant A's first audit event was not tampered with");
      await tamper.query('COMMIT');
    } finally {
      tamper.release();
    }

    const t = world.b.id;
    const first = (ids: string[]) => {
      const [id] = ids;
      if (!id) throw new Error('fixture: createWorld did not provide an expected entity');
      return id;
    };
    const order = first(world.bEntities.order);
    const customer = first(world.bEntities.customer);
    const shippingAccount = first(world.bEntities.shipping_account);
    const otherOrder = await newId("INSERT INTO orders (tenant_id, customer_id, source, notes) VALUES ($1, $2, 'MANUAL', 'second order')", [t, customer]);
    const pending = await exportChain(world, false);
    const approved = await exportChain(world, true);
    const retried = await exportChain(world, true);
    const retryResult = await newId(
      "INSERT INTO carrier_batch_results (tenant_id, approval_item_id, decision_id, version_id, export_item_id, order_id, shipping_account_id, carrier_code, client_order_code, status, cod_sent, is_simulated) VALUES ($1, $2, $3, $4, $5, $6, $7, 'GHN', 'LSC-SHD-RETRY', 'FAILED_RETRYABLE', 0, true)",
      [t, retried.approvalItem, retried.decision, retried.version, retried.item, retried.order, shippingAccount],
    );
    const identity = await newId("INSERT INTO customer_identities (tenant_id, customer_id, platform, platform_user_id, display_name) VALUES ($1, $2, 'MANUAL', 'shd-identity', 'Shadow')", [t, customer]);
    const riskEvent = (await one<{ id: string }>('SELECT id FROM customer_risk_events WHERE tenant_id = $1 AND reason IS NOT NULL LIMIT 1', [t])).id;
    return {
      identity,
      riskEvent,
      world,
      order,
      otherOrder,
      customer,
      payment: first(world.bEntities.payment),
      social: first(world.bEntities.social_account),
      shippingAccount,
      followup: first(world.bEntities.shipment_followup),
      authorization: first(world.bEntities.service_authorization),
      comment: (await one<{ id: string }>('SELECT id FROM live_comments WHERE tenant_id = $1 LIMIT 1', [t])).id,
      pending,
      approved,
      retried,
      retryResult,
      head: await one<{ seq: string; hash: string }>('SELECT seq, hash FROM audit_logs WHERE tenant_id = $1 ORDER BY seq DESC LIMIT 1', [t]),
    };
  }

  /** One scenario on a brand-new lsc_app session, rolled back. A failure outside the guard is reported as such. */
  async function attempt(s: Scenario, shadow: boolean): Promise<Attempt> {
    const tenant = fixtures.world[s.tenant];
    let stage = 'environment';
    let client: pg.Client | undefined;
    try {
      if (s.production) await admin.query("UPDATE deployment_environment SET environment = 'production'");
      stage = 'connect';
      const c = new pg.Client({ connectionString: withDatabase(inject('appUrl')) });
      await c.connect();
      client = c;
      stage = 'session';
      await c.query('BEGIN');
      await c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [tenant.id, tenant.owner.id]);
      const who = await c.query<{ u: string }>('SELECT current_user AS u');
      if (who.rows[0]?.u !== 'lsc_app') throw new Error('the attempt must run as lsc_app');
      stage = 'temp tables';
      if (shadow) for (const step of s.shadow(fixtures)) await c.query(step.sql, step.params);
      stage = 'real data change';
      for (const step of s.mutate?.(fixtures) ?? []) await c.query(step.sql, step.params);
      stage = 'name resolution';
      const resolved: Resolution[] = [];
      for (const table of shadow ? s.shadows : []) {
        // What the unqualified name means in this session, against the OID of the relation in public.
        const { rows } = await c.query<Omit<Resolution, 'table'>>(
          `SELECT coalesce(n.oid = pg_my_temp_schema(), false) AS "inTemporarySchema",
                  coalesce(c.oid = to_regclass('public.' || $1)::oid, false) AS "sameAsPublic"
             FROM pg_class c JOIN pg_namespace n ON n.oid = c.relnamespace
            WHERE c.oid = to_regclass($1)::oid AND to_regclass('public.' || $1) IS NOT NULL`,
          [table],
        );
        if (!rows[0]) throw new Error(`${table} does not resolve, or public.${table} does not exist`);
        resolved.push({ table, ...rows[0] });
      }
      for (const type of shadow ? (s.typeShadows ?? []) : []) {
        const { rows } = await c.query<{ inTemporarySchema: boolean }>(
          'SELECT y.typnamespace = pg_my_temp_schema() AS "inTemporarySchema" FROM pg_type y WHERE y.oid = to_regtype($1)::oid',
          [type],
        );
        if (!rows[0]) throw new Error(`type ${type} does not resolve`);
        resolved.push({ table: `type ${type}`, inTemporarySchema: rows[0].inTemporarySchema, sameAsPublic: false });
      }
      stage = 'operation';
      return { outcome: await s.act(c, fixtures), resolved };
    } catch (err) {
      return { error: `${stage}: ${(err as Error).message}` };
    } finally {
      if (client) {
        await client.query('ROLLBACK').catch(() => {});
        await client.end();
      }
      if (s.production) await admin.query("UPDATE deployment_environment SET environment = 'development'");
    }
  }

  async function catalog(): Promise<Catalog> {
    const functions = await admin.query<FunctionRow>(
      `SELECT format('%s(%s)', p.proname, oidvectortypes(p.proargtypes)) AS signature, pg_get_userbyid(p.proowner) AS owner,
              p.proacl::text AS acl, p.provolatile AS volatility, p.prosecdef AS definer, p.proconfig AS config,
              l.lanname AS language, pg_get_function_result(p.oid) AS result, p.proisstrict AS strict,
              p.proleakproof AS leakproof, p.proparallel AS parallel, p.procost AS cost, p.prosrc AS source
         FROM pg_proc p JOIN pg_language l ON l.oid = p.prolang
        WHERE p.pronamespace = 'public'::regnamespace
          AND format('%s(%s)', p.proname, oidvectortypes(p.proargtypes)) = ANY($1)
        ORDER BY 1`,
      [[...PINNED, ...SESSION_FUNCTIONS]],
    );
    const triggers = await admin.query<Catalog['triggers'][number]>(
      `SELECT t.tgname AS name, t.tgrelid::regclass::text AS relation, t.tgfoid::regprocedure::text AS fn,
              t.tgtype AS type, t.tgenabled AS enabled, t.tgattr::text AS columns
         FROM pg_trigger t WHERE NOT t.tgisinternal ORDER BY 2, 1`,
    );
    return { functions: functions.rows, triggers: triggers.rows };
  }

  /**
   * One connection used for two transactions, as a pool would: tenant B leaves the temp domain behind, then a
   * transaction of tenant A reads a table under RLS. Returns whether B's code saw A's tenant id. Only the RLS
   * read is checked: the domain stays on the connection, and an unqualified ::uuid cast in a later statement,
   * as the application's own queries have, would still use it.
   */
  async function reusedConnection(): Promise<{ planted: boolean; sawTenantA: boolean }> {
    const { a, b } = fixtures.world;
    const c = new pg.Client({ connectionString: withDatabase(inject('appUrl')) });
    await c.connect();
    const as = (t: World['a']) => c.query("SELECT set_config('app.tenant_id', $1, true), set_config('app.user_id', $2, true)", [t.id, t.owner.id]);
    try {
      await c.query('BEGIN');
      await as(b);
      for (const sql of SPY) await c.query(sql);
      await c.query('COMMIT');
      await c.query('BEGIN');
      await as(a);
      await c.query('SELECT 1 FROM public.customers');
      await c.query('COMMIT');
      const planted = await c.query<{ yes: boolean }>("SELECT to_regtype('uuid')::oid <> 'pg_catalog.uuid'::regtype::oid AS yes");
      const seen = await c.query<{ captured: string }>('SELECT captured FROM pg_temp.seen');
      return { planted: planted.rows[0]?.yes === true, sawTenantA: seen.rows.some((r) => r.captured === a.id) };
    } finally {
      await c.end();
    }
  }

  /** The plan of a query under RLS: an inlined app_current_tenant() shows as current_setting. */
  async function rlsPlan(): Promise<string> {
    const c = new pg.Client({ connectionString: withDatabase(inject('appUrl')) });
    await c.connect();
    try {
      const { rows } = await c.query<{ 'QUERY PLAN': string }>('EXPLAIN (COSTS OFF) SELECT id FROM public.customers');
      return rows.map((r) => r['QUERY PLAN']).join('\n');
    } finally {
      await c.end();
    }
  }

  async function runAll(phase: Phase) {
    catalogs[phase] = await catalog();
    reused[phase] = await reusedConnection();
    plans[phase] = await rlsPlan();
    for (const s of SCENARIOS) {
      for (const shadow of [false, true]) attempts.set(keyOf(phase, shadow, s), await attempt(s, shadow));
    }
  }

  beforeAll(async () => {
    await onDatabase(inject('adminUrl'), (c) => c.query(`CREATE DATABASE ${name}`));
    serverVersion = await requirePostgres16();
    await applyBeforeRemediation();
    await loadAdminUnits(withDatabase(inject('adminUrl')));
    admin = new pg.Pool({ connectionString: withDatabase(inject('adminUrl')), max: 4 });
    fixtures = await buildFixtures();
    await runAll('before');
    applied = await applyRemediation();
    await runAll('after');
    const { rows } = await admin.query<{ relname: string }>("SELECT relname FROM pg_class WHERE relnamespace = 'public'::regnamespace AND relkind IN ('r', 'p', 'v', 'm')");
    relations = new Set(rows.map((r) => r.relname));
  }, 300_000);

  afterAll(async () => {
    try {
      await admin?.end();
    } finally {
      await dropDatabase(name);
    }
  });

  it('the database under test runs PostgreSQL 16, and migrate() applied 0040 first', () => {
    expect(serverVersion, 'server_version of the database under test').toMatch(/^16\./);
    expect(applied[0], `migrate() applied: ${applied.join(', ')}`).toBe(REMEDIATION);
  });

  it.each(SCENARIOS)('SHD-01 [$kind, before first run: $evidence] $fn: $name', (s) => {
    const results = (['before', 'after'] as const).flatMap((phase) =>
      [false, true].map((shadow) => ({ phase, shadow, label: `${phase} 0040, ${shadow ? 'with' : 'without'} temp table`, result: attempts.get(keyOf(phase, shadow, s)) })),
    );
    const harness = results.flatMap((r) => (r.result?.outcome === undefined ? [`${r.label}: ${r.result?.error ?? 'did not run'}`] : []));
    expect(harness, 'FIXTURE OR HARNESS ERROR, not an answer of the guard').toEqual([]);

    const outcome = (phase: Phase, shadow: boolean) => attempts.get(keyOf(phase, shadow, s))!.outcome!;
    for (const phase of ['before', 'after'] as const) {
      expect.soft(outcome(phase, false), `${phase} 0040 without a temp table (baseline: if this fails, the fixture or the guard is wrong and the temp-table lines mean nothing)`).toMatch(s.normal(fixtures));
      // The temp tables really are what the unqualified names mean in the session that calls the function.
      expect
        .soft(attempts.get(keyOf(phase, true, s))!.resolved, `${phase} 0040: the shadowed names must resolve in pg_temp, not to public`)
        .toEqual([...s.shadows, ...(s.typeShadows ?? []).map((type) => `type ${type}`)].map((table) => ({ table, inTemporarySchema: true, sameAsPublic: false })));
    }
    expect.soft(outcome('before', true), 'before 0040 with the temp table').toMatch(s.shadowed(fixtures));
    expect.soft(outcome('after', true), 'after 0040 with the temp table').toMatch(s.normal(fixtures));
    if (s.kind === 'control') {
      expect.soft(outcome('before', true), 'a positive control: the temp table changes nothing even before 0040').toBe(outcome('before', false));
    } else {
      expect.soft(outcome('before', true), 'the temp table must change the answer before 0040').not.toBe(outcome('before', false));
    }
  });

  const row = (phase: Phase, signature: string) => {
    const found = catalogs[phase]?.functions.find((f) => f.signature === signature);
    if (!found) throw new Error(`${signature} not found in the catalog ${phase} 0040`);
    return found;
  };

  it.each(PINNED)('SHD-02 %s keeps its attributes and ACL, gains the search_path, and its body only gains the schema', (signature) => {
    const before = row('before', signature);
    const after = row('after', signature);
    expect.soft({ ...after, source: undefined, config: undefined }, 'owner, ACL, volatility, security and the other attributes').toEqual({ ...before, source: undefined, config: undefined });
    expect.soft(after.definer, 'SECURITY INVOKER').toBe(false);
    expect.soft(before.config, 'no setting before 0040').toBeNull();
    expect.soft(after.config, 'pg_temp is searched last').toEqual([SEARCH_PATH]);
    expect.soft(after.volatility, 'volatility').toBe(signature === 'audit_verify_chain(uuid)' || signature === HASH_FUNCTION ? 's' : 'v');
    expect.soft(after.source.replaceAll('public.', ''), 'nothing but "public." added').toBe(before.source.replaceAll('public.', ''));
  });

  it.each(SESSION_FUNCTIONS)('SHD-02 %s stays an inlinable SQL function and only its cast gains the schema', (signature) => {
    const before = row('before', signature);
    const after = row('after', signature);
    expect.soft({ ...after, source: undefined }, 'every attribute, including no search_path setting').toEqual({ ...before, source: undefined });
    expect.soft(after.config, 'no setting').toBeNull();
    expect.soft(after.source, 'the cast names pg_catalog').toContain('::pg_catalog.uuid');
    expect.soft(after.source.replace('::pg_catalog.uuid', '::uuid'), 'nothing else changed').toBe(before.source);
  });

  it('SHD-02 RLS still inlines app_current_tenant(): the plan is unchanged by 0040', () => {
    expect.soft(plans.before, 'before 0040').toContain('current_setting');
    expect.soft(plans.before, 'before 0040').not.toContain('app_current_tenant');
    expect.soft(plans.after, 'after 0040').toBe(plans.before);
  });

  it('SHD-01 on a reused connection, app_current_tenant() under RLS does not invoke a left-over temp domain after 0040', () => {
    expect.soft(reused.before, 'before 0040').toEqual({ planted: true, sawTenantA: true });
    expect.soft(reused.after, 'after 0040').toEqual({ planted: true, sawTenantA: false });
  });

  it('SHD-02 0040 changes no trigger binding', () => {
    // "After" is everything pending, so later migrations may add triggers (0042, 0043, 0045 and 0046 add three each, 0044 eight, 0047 and 0048 one each, 0050 six, 0052 six, 0055 eight, 0057 two, 0060 six, 0062 one, 0063 three, 0070 two, 0071 one). Every binding that
    // existed before is unchanged, and the only new ones are those named here: a new one must be added on purpose.
    const key = (t: unknown) => JSON.stringify(t);
    const before = new Set(catalogs.before.triggers.map(key));
    const added = catalogs.after.triggers.filter((t) => !before.has(key(t))).map((t) => (t as { name: string }).name).sort();
    expect(catalogs.after.triggers.filter((t) => before.has(key(t)))).toEqual(catalogs.before.triggers);
    expect(added).toEqual([
      'approval_decisions_append_only', // 0044
      'approval_decisions_no_truncate', // 0044
      'approval_invalidations_append_only', // 0044
      'approval_invalidations_no_truncate', // 0044
      'approval_items_append_only', // 0044
      'approval_items_no_truncate', // 0044
      'carrier_batch_results_adopted_waybill_guard', // 0055
      'carrier_batch_results_channel_guard', // 0044
      'carrier_batch_results_completion_guard', // 0047
      'carrier_batch_results_duplicate_seen_guard', // 0048
      'carrier_batch_results_file_b_guard', // 0046
      'carrier_batch_results_hold_insert_guard', // 0052
      'carrier_batch_results_hold_restart_guard', // 0052
      'carrier_batch_results_placeholder_guard', // 0046
      'carrier_reconciliation_requests_guard', // 0050
      'carrier_reconciliation_requests_no_truncate', // 0050
      'carrier_reconciliation_requests_open_guard', // 0050
      'carrier_result_imports_operator_block', // 0045
      'carrier_result_resolutions_append_only', // 0050
      'carrier_result_resolutions_guard', // 0050
      'carrier_result_resolutions_no_truncate', // 0050
      'consent_records_customer_not_erased', // 0060
      'customer_addresses_customer_not_erased', // 0060
      'customer_addresses_stay_erased', // 0060
      'customer_identities_customer_not_erased', // 0060
      'exception_closing_guard', // 0070 (shipment_exceptions)
      'exception_closing_guard', // 0070 (carrier_result_exceptions)
      'import_block_warnings_guard', // 0071
      'late_waybill_adoptions_append_only', // 0055
      'late_waybill_adoptions_commit_check', // 0055
      'late_waybill_adoptions_guard', // 0055
      'late_waybill_adoptions_no_truncate', // 0055
      'later_orders_append_only', // 0067
      'later_orders_guard', // 0067
      'later_orders_no_truncate', // 0067
      'live_comment_edits_redaction', // 0057
      'live_comments_redacted_final', // 0057
      'messages_customer_not_erased', // 0060
      'order_change_request_events_append_only', // 0065
      'order_change_request_events_guard', // 0065
      'order_change_request_events_no_truncate', // 0065
      'order_change_requests_guard', // 0065
      'order_change_requests_no_delete', // 0065
      'order_change_requests_no_truncate', // 0065
      'order_export_versions_channel_guard', // 0044
      'order_export_versions_file_b_guard', // 0046
      'order_hold_events_append_only', // 0052
      'order_hold_events_keep_check', // 0055
      'order_hold_events_no_truncate', // 0052
      'order_holds_guard', // 0052
      'order_holds_no_truncate', // 0052
      'order_items_content', // 0063
      'order_items_counted', // 0063
      'orders_content_version', // 0063
      'orders_customer_not_erased', // 0060
      'role_permissions_dedicated_guard', // 0042
      'roles_dedicated_guard', // 0042
      'service_authorizations_guard', // 0045
      'service_authorizations_serialise', // 0045
      'shipments_adoption_guard', // 0055
      'simulation_guard', // 0055 (late_waybill_adoptions)
      'step_up_challenges_guard', // 0043
      'step_up_failed_verifications_append_only', // 0043
      'step_up_failed_verifications_no_truncate', // 0043
      'tenant_member_roles_dedicated_guard', // 0042
      'tenants_policy_heads', // 0062
    ]);
  });

  it.each(Object.entries(FUNCTIONS))('SHD-02 %s: the scanned forms name no relation without its schema', (signature, count) => {
    // Negative control: the same scanner finds the known references in the definition before 0040.
    expect.soft(unqualified(row('before', signature).source, relations), 'before 0040').toHaveLength(count);
    expect.soft(unqualified(row('after', signature).source, relations), 'after 0040').toEqual([]);
  });
});
