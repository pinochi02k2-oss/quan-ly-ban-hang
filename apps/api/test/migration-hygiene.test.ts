/**
 * No test may run the SQL of a migration by hand in a way that could reach the held one (ADR-018 D1.5; S3b, H1).
 *
 * A scan of the syntax tree (the TypeScript compiler), so a heuristic about what a file does, not a proof about what
 * it can reach at run time. A test file that reads migration files and also calls `.query(` is accepted only if it
 * goes through the planner: it has a real `import` of `planRepositoryMigrations` from the planner module of
 * `packages/db/src/plan`, and a real call of the imported symbol. A name in a comment, a string or a template does
 * not count, and neither does an import that is never called. Otherwise the file must be named in ALLOWED, with the
 * reason. No database.
 *
 * What it does NOT show: that a file which does call the planner never runs other SQL by another path, or that no
 * helper elsewhere reaches a migration file. The execution barrier (`support/held-barrier.ts`) stopped held SQL at run
 * time while 0040 was held; since 2026-12-10 nothing is held and the barrier is installed only by the manual harness suite.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import * as ts from 'typescript';
import { describe, expect, it } from 'vitest';

const TESTS = path.join(__dirname);

const PLANNER = 'planRepositoryMigrations';
/** The planner module as a test names it: a path ending in packages/db/src/plan, with or without an extension. */
const PLANNER_MODULE = /(^|\/)packages\/db\/src\/plan(\.[jt]s)?$/;
/** The directory of the migration files as a string names it; the table `schema_migrations` does not match. */
const MIGRATIONS_PATH = /(^|\/)migrations(\/|$)/;

export interface Analysis {
  /** A real, value (not type-only) import of the planner from the planner module. */
  importsPlanner: boolean;
  /** A real call of that import. */
  callsPlanner: boolean;
  /** A call of readFile/readFileSync and a reference to the migrations directory. */
  readsMigrationFiles: boolean;
  /** A call of something named `query` on an object. */
  runsSql: boolean;
}

/** Reads the source as syntax. Comments are not nodes, and what is inside a string is text, not code. */
export function analyze(source: string): Analysis {
  const file = ts.createSourceFile('scanned.ts', source, ts.ScriptTarget.Latest, true, ts.ScriptKind.TS);

  const locals = new Set<string>();
  const namespaces = new Set<string>();
  for (const statement of file.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!PLANNER_MODULE.test(statement.moduleSpecifier.text)) continue;
    const clause = statement.importClause;
    if (!clause || clause.isTypeOnly) continue;
    const bindings = clause.namedBindings;
    if (bindings && ts.isNamedImports(bindings)) {
      for (const element of bindings.elements) {
        if (!element.isTypeOnly && (element.propertyName ?? element.name).text === PLANNER) locals.add(element.name.text);
      }
    } else if (bindings && ts.isNamespaceImport(bindings)) {
      namespaces.add(bindings.name.text);
    }
  }

  let callsPlanner = false;
  let readsFile = false;
  let namesMigrationsDirectory = false;
  let runsSql = false;

  const visit = (node: ts.Node): void => {
    if (ts.isCallExpression(node)) {
      const callee = node.expression;
      if (ts.isIdentifier(callee)) {
        if (locals.has(callee.text)) callsPlanner = true;
        if (callee.text === 'readFile' || callee.text === 'readFileSync') readsFile = true;
      } else if (ts.isPropertyAccessExpression(callee)) {
        const method = callee.name.text;
        if (method === 'query') runsSql = true;
        if (method === 'readFile' || method === 'readFileSync') readsFile = true;
        if (method === PLANNER && ts.isIdentifier(callee.expression) && namespaces.has(callee.expression.text)) callsPlanner = true;
      }
    } else if (ts.isIdentifier(node)) {
      if (node.text === 'MIGRATIONS') namesMigrationsDirectory = true;
    } else if (ts.isStringLiteral(node) || ts.isNoSubstitutionTemplateLiteral(node) || ts.isTemplateHead(node) || ts.isTemplateMiddle(node) || ts.isTemplateTail(node)) {
      if (MIGRATIONS_PATH.test(node.text)) namesMigrationsDirectory = true;
    }
    ts.forEachChild(node, visit);
  };
  visit(file);

  return { importsPlanner: locals.size > 0 || namespaces.size > 0, callsPlanner, readsMigrationFiles: readsFile && namesMigrationsDirectory, runsSql };
}

const throughPlanner = (a: Analysis) => a.importsPlanner && a.callsPlanner;
const offends = (a: Analysis) => a.readsMigrationFiles && a.runsSql && !throughPlanner(a);

/**
 * The files that may read migration files and run SQL without the planner. Concrete paths, relative to this
 * directory, no patterns. `masks` says whether the scan would flag the file without the entry; a test checks it, so
 * an entry cannot stay after it stops being true, nor start hiding something it was not written for.
 */
const ALLOWED: Record<string, { reason: string; masks: boolean }> = {
  'migrate-guard.harness.ts': {
    reason: 'sends the migration files to a stand-in client that sits behind the barrier; no connection is opened, so no database can receive them',
    masks: true,
  },
  'migration-hygiene.test.ts': {
    reason: 'this file: it holds the source fixtures that test the scanner as strings, which are analysed and never executed',
    masks: false,
  },
};

function testFiles(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return testFiles(full);
    return entry.name.endsWith('.ts') ? [full] : [];
  });
}

/** The reading and the query the fixtures share, so that only the planner part differs between them. */
const BY_HAND = [
  "import { readFileSync } from 'node:fs';",
  "const MIGRATIONS = '../../../packages/db/migrations';",
  'const sql = readFileSync(MIGRATIONS + "/" + file, "utf8");',
  'await client.query(sql);',
];
const IMPORT = "import { planRepositoryMigrations } from '../../../packages/db/src/plan';";
const fixture = (...lines: string[]) => [...lines, ...BY_HAND].join('\n');

describe('tests that read migration files', () => {
  const files = testFiles(TESTS).map((file) => ({
    name: path.relative(TESTS, file).replaceAll('\\', '/'),
    analysis: analyze(readFileSync(file, 'utf8')),
  }));

  it('HYG-01 any that also runs SQL goes through the planner, or is named with its reason', () => {
    const offenders = files.filter(({ name, analysis }) => offends(analysis) && !(name in ALLOWED)).map(({ name }) => name);
    expect(offenders).toEqual([]);
  });

  it('HYG-01 the allowlist is concrete, explained, and every entry is still true', () => {
    expect(Object.keys(ALLOWED).sort(), 'a new entry is a decision: change this list with it').toEqual(['migrate-guard.harness.ts', 'migration-hygiene.test.ts']);
    for (const [name, { reason, masks }] of Object.entries(ALLOWED)) {
      expect(name, name).toMatch(/^[A-Za-z0-9_.\-/]+\.ts$/); // no wildcard, no directory
      expect(reason.length, `${name}: a reason`).toBeGreaterThanOrEqual(40);
      const entry = files.find((f) => f.name === name);
      expect(entry, `${name} still exists`).toBeDefined();
      expect(offends(entry!.analysis), `${name}: does the scan flag it without the entry`).toBe(masks);
    }
  });

  describe('the scanner tells real code from text', () => {
    it('HYG-01 rejects: the planner named only in a comment', () => {
      const a = analyze(fixture('// planRepositoryMigrations plans it', '/* import { planRepositoryMigrations } from "../../../packages/db/src/plan"; */'));
      expect(a.importsPlanner).toBe(false);
      expect(offends(a)).toBe(true);
    });

    it('HYG-01 rejects: the planner named only in a string or a template', () => {
      expect(offends(analyze(fixture("const note = 'planRepositoryMigrations(files)';")))).toBe(true);
      expect(offends(analyze(fixture('const note = `${1} planRepositoryMigrations(files)`;')))).toBe(true);
      expect(offends(analyze(fixture(`const code = "import { planRepositoryMigrations } from '../../../packages/db/src/plan'; planRepositoryMigrations(f)";`)))).toBe(true);
    });

    it('HYG-01 rejects: an import that is never called', () => {
      const a = analyze(fixture(IMPORT));
      expect(a.importsPlanner).toBe(true);
      expect(a.callsPlanner).toBe(false);
      expect(offends(a)).toBe(true);
    });

    it('HYG-01 rejects: a call that is only named in a comment while the SQL is run directly', () => {
      const a = analyze(fixture(IMPORT, '// planRepositoryMigrations(files, state)'));
      expect(a.callsPlanner).toBe(false);
      expect(offends(a)).toBe(true);
    });

    it('HYG-01 rejects: a helper that runs migration SQL on a client with no planner-approved list', () => {
      const helper = [
        "import { readdirSync, readFileSync } from 'node:fs';",
        "import path from 'node:path';",
        "const MIGRATIONS = path.join(__dirname, '../../../packages/db/migrations');",
        'export async function applyAll(client: { query(sql: string): Promise<unknown> }) {',
        '  for (const file of readdirSync(MIGRATIONS)) await client.query(readFileSync(path.join(MIGRATIONS, file), "utf8"));',
        '}',
      ].join('\n');
      const a = analyze(helper);
      expect(a.readsMigrationFiles && a.runsSql).toBe(true);
      expect(offends(a)).toBe(true);
    });

    it('HYG-01 rejects: an import of the planner from some other module, and a type-only import', () => {
      expect(offends(analyze(fixture("import { planRepositoryMigrations } from './elsewhere';", 'planRepositoryMigrations(files);')))).toBe(true);
      expect(offends(analyze(fixture("import type { planRepositoryMigrations } from '../../../packages/db/src/plan';", 'planRepositoryMigrations(files);')))).toBe(true);
      expect(offends(analyze(fixture("import { type planRepositoryMigrations } from '../../../packages/db/src/plan';", 'planRepositoryMigrations(files);')))).toBe(true);
    });

    it('HYG-01 accepts: a real import and a real call, also under an alias or a namespace', () => {
      const direct = analyze(fixture(IMPORT, 'const plan = planRepositoryMigrations(files, state);'));
      expect(direct.importsPlanner && direct.callsPlanner).toBe(true);
      expect(offends(direct)).toBe(false);
      const alias = analyze(fixture("import { planRepositoryMigrations as planIt } from '../../../packages/db/src/plan.ts';", 'planIt(files, state);'));
      expect(offends(alias)).toBe(false);
      const namespace = analyze(fixture("import * as planner from '../../../packages/db/src/plan';", 'planner.planRepositoryMigrations(files, state);'));
      expect(offends(namespace)).toBe(false);
    });

    it('HYG-01 does not read the table schema_migrations as the directory, and a test that only hashes the files is not a run', () => {
      const table = "import { readFileSync } from 'node:fs'; readFileSync(p); await c.query('SELECT name FROM schema_migrations');";
      expect(analyze(table).readsMigrationFiles).toBe(false);
      const hashOnly = "import { readFileSync } from 'node:fs'; const MIGRATIONS = 'x'; hash(readFileSync(MIGRATIONS + f));";
      expect(offends(analyze(hashOnly))).toBe(false);
    });
  });
});
