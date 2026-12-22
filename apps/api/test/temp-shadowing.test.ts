/**
 * Source-level checks of migration 0040 (ADR-018 D7). No database: this reads the SQL files.
 *
 * What it checks: 0040 is the reviewed file (SHA-256); it holds eight restated functions, two ALTER FUNCTION and
 * two session functions and nothing else; the ten pin search_path to "public, pg_temp"; the restated bodies and
 * headers equal the previous definitions except for "public." and that setting; every relation of the previous
 * migrations that they name is written with "public."; the two session functions have no SET and only their cast
 * gained "pg_catalog.".
 *
 * What it does NOT check: that PostgreSQL accepts 0040, or that 0040 stops temporary objects from taking over
 * names. It replaces 65 runtime tests and is not equivalent to them. The relation check knows the tables created
 * or renamed by earlier migrations only; type names, functions and operators are not examined, and the pinned
 * search_path is what is meant to cover those.
 */
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';

const MIGRATIONS = join(__dirname, '../../../packages/db/migrations');
const REMEDIATION = '0040_function_relation_qualification.sql';
const SHA256 = '018630dd0a9a6159ff86647fdb9542c1e6cb5cda8a87b8a61e085eef5672dd98';

/** Restated by 0040, with the number of relation references each had without a schema. */
const RESTATED: Record<string, number> = {
  forbid_simulated_in_production: 1,
  payment_transactions_refund_cap: 3,
  carrier_batch_results_guard: 6,
  approval_decisions_guard: 2,
  service_authorizations_check_scopes: 1,
  followup_attempts_only_while_active: 2,
  audit_events_chain: 1,
  audit_verify_chain: 2,
};
const ALTERED = ['audit_event_hash', 'redaction_once'];
const SESSION = ['app_current_tenant', 'app_current_user'];

const read = (name: string) => readFileSync(join(MIGRATIONS, name), 'utf8');
const files = readdirSync(MIGRATIONS)
  .filter((f) => f.endsWith('.sql'))
  .sort();
const earlier = files.filter((f) => f < REMEDIATION);

/** Top-level statements without comments. String literals, quoted names and dollar-quoted bodies are kept as written. */
function statements(sql: string): string[] {
  const out: string[] = [];
  let current = '';
  let i = 0;
  while (i < sql.length) {
    const rest = sql.slice(i);
    const comment = /^--[^\n]*|^\/\*[\s\S]*?\*\//.exec(rest);
    if (comment) {
      current += ' ';
      i += comment[0].length;
      continue;
    }
    const tag = /^\$[A-Za-z_]*\$/.exec(rest)?.[0];
    const quoted = tag ? undefined : /^'(?:[^']|'')*'|^"(?:[^"]|"")*"/.exec(rest)?.[0];
    if (tag) {
      const end = sql.indexOf(tag, i + tag.length);
      if (end < 0) throw new Error(`unterminated ${tag}`);
      current += sql.slice(i, end + tag.length);
      i = end + tag.length;
    } else if (quoted) {
      current += quoted;
      i += quoted.length;
    } else if (sql[i] === ';') {
      if (current.trim()) out.push(current.trim());
      current = '';
      i += 1;
    } else {
      current += sql[i];
      i += 1;
    }
  }
  if (current.trim()) out.push(current.trim());
  return out;
}

interface Definition {
  name: string;
  /** From the name up to AS, whitespace collapsed. */
  header: string;
  body: string;
}

function definition(statement: string): Definition | undefined {
  const start = /^CREATE\s+(?:OR\s+REPLACE\s+)?FUNCTION\s+(?:public\.)?(?=([a-z_][a-z0-9_]*)\s*\()/i.exec(statement);
  if (!start) return undefined;
  const open = /\$[A-Za-z_]*\$/.exec(statement);
  if (!open) throw new Error(`${start[1]}: no dollar-quoted body`);
  const close = statement.lastIndexOf(open[0]);
  if (statement.slice(close + open[0].length).trim()) throw new Error(`${start[1]}: unexpected text after the body`);
  const header = statement
    .slice(start[0].length, open.index)
    .replace(/\s+/g, ' ')
    .replace(/ AS $/i, '')
    .trim();
  return { name: start[1]!, header, body: statement.slice(open.index + open[0].length, close) };
}

/** The last definition of each function in the migrations before 0040. */
const previous = new Map<string, Definition>();
for (const file of earlier) {
  for (const statement of statements(read(file))) {
    const d = definition(statement);
    if (d) previous.set(d.name, d);
  }
}

const relations = new Set<string>();
for (const file of earlier) {
  for (const statement of statements(read(file))) {
    const created = /^CREATE\s+(?:TABLE|VIEW|MATERIALIZED\s+VIEW)\s+(?:IF\s+NOT\s+EXISTS\s+)?(?:public\.)?([a-z_][a-z0-9_]*)/i.exec(statement);
    const renamed = /^ALTER\s+TABLE\s+[a-z_.]+\s+RENAME\s+TO\s+([a-z_][a-z0-9_]*)$/i.exec(statement);
    const name = created?.[1] ?? renamed?.[1];
    if (name) relations.add(name);
  }
}

/** References to known relations in a function body, split by whether they are written as public.<name>. */
function references(body: string) {
  const code = body.replace(/--[^\n]*/g, ' ').replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/'(?:[^']|'')*'/g, "''");
  const qualified: string[] = [];
  const unqualified: string[] = [];
  for (const m of code.matchAll(/(?:\b([A-Za-z_][A-Za-z0-9_]*)\s*\.\s*)?\b([a-z_][a-z0-9_]*)\b/g)) {
    const [, qualifier, name] = m;
    if (qualifier && relations.has(qualifier) && !relations.has(name!)) {
      unqualified.push(qualifier); // table.column with the table written bare
    } else if (relations.has(name!)) {
      if (qualifier === 'public') qualified.push(name!);
      else if (!qualifier || qualifier.startsWith('pg_')) unqualified.push(name!);
    }
  }
  return { qualified, unqualified };
}

const PIN = / SET search_path = public, pg_temp(?= |$)/;
const clauses = (header: string) => header.match(/\bSET\b/gi)?.length ?? 0;
const withoutSchema = (text: string) => text.replaceAll('public.', '');

/** Everything wrong with a candidate text of 0040; empty for the reviewed file. */
function problems(sql: string): string[] {
  const found: string[] = [];
  const restated = new Map<string, Definition>();
  const altered: string[] = [];
  for (const statement of statements(sql)) {
    const d = definition(statement);
    const alter = /^ALTER FUNCTION ([a-z_]+) ?\([^()]*\) SET search_path = public, pg_temp$/.exec(statement.replace(/\s+/g, ' '));
    if (d) {
      if (restated.has(d.name)) found.push(`${d.name}: defined twice`);
      restated.set(d.name, d);
    } else if (alter) altered.push(alter[1]!);
    else found.push(`unexpected statement: ${statement.replace(/\s+/g, ' ').slice(0, 60)}`);
  }
  const expect_ = (what: string, actual: string[], wanted: string[]) => {
    if (JSON.stringify([...actual].sort()) !== JSON.stringify([...wanted].sort())) found.push(`${what}: ${actual.sort().join(', ')}`);
  };
  expect_('restated functions', [...restated.keys()], [...Object.keys(RESTATED), ...SESSION]);
  expect_('altered functions', altered, ALTERED);

  for (const [name, count] of Object.entries(RESTATED)) {
    const now = restated.get(name);
    const before = previous.get(name);
    if (!now || !before) continue;
    if (!PIN.test(now.header) || clauses(now.header) !== 1) found.push(`${name}: search_path is not pinned exactly`);
    if (/\bSECURITY DEFINER\b/i.test(now.header)) found.push(`${name}: SECURITY DEFINER`);
    if (now.header.replace(PIN, '') !== before.header) found.push(`${name}: header differs beyond the setting`);
    if (withoutSchema(now.body) !== withoutSchema(before.body)) found.push(`${name}: body differs beyond "public."`);
    const refs = references(now.body);
    if (refs.unqualified.length > 0) found.push(`${name}: unqualified ${refs.unqualified.join(', ')}`);
    if (refs.qualified.length !== count) found.push(`${name}: ${refs.qualified.length} qualified references, expected ${count}`);
  }
  for (const name of SESSION) {
    const now = restated.get(name);
    const before = previous.get(name);
    if (!now || !before) continue;
    if (clauses(now.header) !== 0) found.push(`${name}: has a SET clause`);
    if (now.header !== before.header) found.push(`${name}: header differs`);
    const casts = now.body.match(/::\s*[A-Za-z_][\w.]*/g) ?? [];
    if (casts.length !== 1 || casts[0] !== '::pg_catalog.uuid') found.push(`${name}: casts are ${casts.join(', ') || 'none'}`);
    if (now.body.replace('::pg_catalog.uuid', '::uuid') !== before.body) found.push(`${name}: body differs beyond the cast`);
  }
  return found;
}

const reviewed = read(REMEDIATION);
/** The reviewed text with one change; fails if the change did not apply. */
function changed(from: string | RegExp, to: string): string {
  // A function, so that "$$" in the replacement stays two dollar signs.
  const out = reviewed.replace(from, () => to);
  if (out === reviewed) throw new Error(`mutation did not apply: ${String(from)}`);
  return out;
}

describe('migration 0040, source level (no database)', () => {
  it('SHD-03 is the reviewed file', () => {
    expect(createHash('sha256').update(readFileSync(join(MIGRATIONS, REMEDIATION))).digest('hex')).toBe(SHA256);
  });

  it('SHD-04 holds ten functions with a pinned search_path, two session functions without, and nothing else', () => {
    expect(Object.keys(RESTATED).length + ALTERED.length).toBe(10);
    expect(SESSION).toHaveLength(2);
    expect(statements(reviewed)).toHaveLength(12);
    expect(problems(reviewed)).toEqual([]);
  });

  it('SHD-05 the previous definitions of all twelve functions are found', () => {
    expect([...Object.keys(RESTATED), ...ALTERED, ...SESSION].filter((n) => !previous.has(n))).toEqual([]);
  });

  it.each(Object.entries(RESTATED))('SHD-06 %s: %i relation references gained "public." (the previous body had them bare)', (name, count) => {
    expect(references(previous.get(name)!.body)).toMatchObject({ qualified: [] });
    expect(references(previous.get(name)!.body).unqualified).toHaveLength(count);
    const now = statements(reviewed).map(definition).find((d) => d?.name === name)!;
    expect(references(now.body).unqualified).toEqual([]);
    expect(references(now.body).qualified).toHaveLength(count);
  });

  it('SHD-06 eighteen references in total', () => {
    expect(Object.values(RESTATED).reduce((a, b) => a + b, 0)).toBe(18);
  });

  it.each(ALTERED)('SHD-07 %s is only altered: its current body names no relation of the schema', (name) => {
    expect(references(previous.get(name)!.body)).toEqual({ qualified: [], unqualified: [] });
    expect(previous.get(name)!.header).not.toMatch(/\bSECURITY DEFINER\b/i);
  });

  it('SHD-08 no later migration redefines or alters any of the twelve functions', () => {
    // A new trigger that only calls one of them (EXECUTE FUNCTION, as in 0057) changes no function. GRANT EXECUTE ON FUNCTION still counts.
    const touched = new RegExp(`(?<!\\bEXECUTE\\s+)\\bFUNCTION\\s+(?:public\\.)?(${[...Object.keys(RESTATED), ...ALTERED, ...SESSION].join('|')})\\b`, 'i');
    for (const s of ['CREATE OR REPLACE FUNCTION redaction_once() RETURNS trigger', 'ALTER FUNCTION public.redaction_once() RESET ALL', 'DROP FUNCTION redaction_once()', 'GRANT EXECUTE ON FUNCTION redaction_once() TO PUBLIC']) expect(s).toMatch(touched);
    expect('CREATE TRIGGER t BEFORE UPDATE ON x FOR EACH ROW EXECUTE FUNCTION redaction_once()').not.toMatch(touched);
    for (const file of files.filter((f) => f > REMEDIATION)) {
      expect(statements(read(file)).filter((s) => touched.test(s)), file).toEqual([]);
    }
  });

  it.each([
    ['one reference loses its schema', () => changed('FROM public.deployment_environment', 'FROM deployment_environment'), /forbid_simulated_in_production: unqualified deployment_environment/],
    ['a join loses its schema', () => changed('JOIN public.order_export_items', 'JOIN order_export_items'), /carrier_batch_results_guard: unqualified order_export_items/],
    ['a row type loses its schema', () => changed('public.audit_logs%ROWTYPE', 'audit_logs%ROWTYPE'), /audit_verify_chain: unqualified audit_logs/],
    ['a reference moves to the temporary schema', () => changed('FROM public.delegable_scopes', 'FROM pg_temp.delegable_scopes'), /service_authorizations_check_scopes: unqualified/],
    ['a setting is removed', () => changed(' SET search_path = public, pg_temp AS $$', ' AS $$'), /search_path is not pinned/],
    ['a setting is only a comment', () => changed(' SET search_path = public, pg_temp AS $$', ' -- SET search_path = public, pg_temp\nAS $$'), /search_path is not pinned/],
    ['pg_temp is searched first', () => changed('SET search_path = public, pg_temp AS $$', 'SET search_path = pg_temp, public AS $$'), /search_path is not pinned/],
    ['an ALTER is dropped', () => changed(/ALTER FUNCTION redaction_once\(\)[^;]*;/, ''), /altered functions/],
    ['a guard condition is weakened', () => changed("f.outcome <> 'APPROVED' OR ", ''), /carrier_batch_results_guard: body differs/],
    ['a function becomes SECURITY DEFINER', () => changed('LANGUAGE plpgsql SET', 'LANGUAGE plpgsql SECURITY DEFINER SET'), /SECURITY DEFINER/],
    ['a session function gains a setting', () => changed('LANGUAGE sql STABLE AS', 'LANGUAGE sql STABLE SET search_path = public, pg_temp AS'), /app_current_tenant: has a SET clause/],
    ['a session cast loses pg_catalog', () => changed('::pg_catalog.uuid', '::uuid'), /app_current_tenant: casts are ::uuid/],
    ['a privilege statement is added', () => `${reviewed}\nGRANT EXECUTE ON FUNCTION redaction_once() TO PUBLIC;`, /unexpected statement: GRANT/],
  ])('SHD-09 negative control: %s is reported', (_label, mutate, message) => {
    expect(problems(mutate()).join('\n')).toMatch(message);
  });
});
