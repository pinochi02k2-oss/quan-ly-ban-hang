/**
 * CIH-01..09: what the workflow of the CI and the end-to-end script may not contain (ADR-018 D9.3, D8.2; S8, founder
 * decision of 2026-12-03). A scan of text, with no database: it reads `.github/workflows/ci.yml` and the source of the
 * repository, and says nothing about what GitHub does with the workflow.
 *
 * What it does NOT show: that the workflow is valid for GitHub Actions, that a job runs, or that the held migration
 * cannot be applied by some other path. It keeps database URLs and the old Postgres services from coming back to the
 * workflow, and keeps the two names of the held-migration exception (`real-hold`, `--apply-held`) out of the code.
 */
import { readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const ROOT = path.resolve(__dirname, '../../..');
const rel = (file: string) => path.relative(ROOT, file).split(path.sep).join('/');
const read = (file: string) => readFileSync(path.join(ROOT, file), 'utf8');

const CI = read('.github/workflows/ci.yml');
/** The workflow without its comment lines: a comment may explain what is not there. */
const CI_CODE = CI.split('\n').filter((line) => !line.trimStart().startsWith('#')).join('\n');

/** The lines of one job: from `  name:` to the next line that opens a job. */
function jobBlock(name: string): string {
  const lines = CI.split('\n');
  const start = lines.findIndex((line) => line === `  ${name}:`);
  if (start < 0) throw new Error(`no job ${name}`);
  const end = lines.findIndex((line, index) => index > start && /^ {2}[a-z][a-z0-9-]*:$/.test(line));
  return lines.slice(start, end < 0 ? undefined : end).filter((line) => !line.trimStart().startsWith('#')).join('\n');
}

describe('the workflow of the CI', () => {
  it('CIH-01 holds no database URL, no Postgres service, no migration and no seed', () => {
    const forbidden: [string, RegExp][] = [
      ['DATABASE_URL', /DATABASE_URL/],
      ['DATABASE_ADMIN_URL', /DATABASE_ADMIN_URL/],
      ['TEST_DATABASE_ADMIN_URL', /TEST_DATABASE_ADMIN_URL/],
      ['PG_TOOLS_CONTAINER', /PG_TOOLS_CONTAINER/],
      ['POSTGRES_PASSWORD', /POSTGRES_PASSWORD/],
      ['POSTGRES_DB', /POSTGRES_DB/],
      ['a Postgres image', /image:\s*postgres/],
      ['a service called postgres', /^\s{6}postgres:\s*$/m],
      ['a job service of postgres', /services\.postgres/],
      ['db:migrate', /db:migrate/],
      ['db:load-admin-units', /db:load-admin-units/],
      ['db:seed', /db:seed/],
      ['PGHOST and the other PG* variables', /\bPG[A-Z]+\s*:/],
    ];
    const found = forbidden.filter(([, pattern]) => pattern.test(CI_CODE)).map(([name]) => name);
    expect(found).toEqual([]);
  });

  it('CIH-02 has the four jobs it had and the images job (founder decision 2026-12-18), and no other', () => {
    // The jobs are the keys with two spaces of indentation below `jobs:`; the keys of a job are deeper.
    const lines = CI.split('\n');
    const afterJobs = lines.slice(lines.findIndex((line) => line === 'jobs:') + 1);
    const jobs = afterJobs.filter((line) => /^ {2}[a-z][a-z0-9-]*:$/.test(line)).map((line) => line.trim().slice(0, -1));
    expect(jobs).toEqual(['verify', 'e2e', 'images', 'load', 'mutation']);
  });

  it('CIH-12 builds the staging images without a service, a secret, a registry login or a push, within 20 minutes', () => {
    const images = jobBlock('images');
    expect(images).not.toMatch(/^\s{4}services:/m);
    expect(images).not.toMatch(/secrets\./);
    expect(images).not.toMatch(/docker (login|push)|buildx .*--push|\baws\b|\becr\b/i);
    expect(images.match(/timeout-minutes:\s*(\d+)/)?.[1]).toBe('20');
    expect(images).toMatch(/docker build --target api/);
    expect(images).toMatch(/docker build --target web/);
  });

  it('CIH-13 scans both staging images with Trivy pinned by commit SHA, fails on fixable CRITICAL and uploads a CycloneDX SBOM of each', () => {
    const images = jobBlock('images');
    const steps = images.split(/\n {6}- /);
    // Every use of the scanner is pinned to a full commit SHA, never a tag or a branch.
    const uses = images.match(/uses:\s*aquasecurity\/trivy-action@\S+/g) ?? [];
    expect(uses.length).toBeGreaterThanOrEqual(4);
    for (const use of uses) expect(use).toMatch(/@[0-9a-f]{40}$/);
    const step = (pattern: RegExp) => steps.filter((part) => /aquasecurity\/trivy-action@/.test(part) && pattern.test(part));
    for (const image of ['lsc-api:ci', 'lsc-web:ci']) {
      const ref = new RegExp(`image-ref:\\s*${image}\\s*$`, 'm');
      const gate = step(/severity:\s*CRITICAL\s*$/m).filter((part) => ref.test(part));
      expect(gate).toHaveLength(1);
      expect(gate[0]).toMatch(/exit-code:\s*'1'/);
      expect(gate[0]).toMatch(/ignore-unfixed:\s*true/);
      expect(gate[0]).toMatch(/vuln-type:\s*os,library/);
      const sbom = step(/format:\s*cyclonedx/).filter((part) => ref.test(part));
      expect(sbom).toHaveLength(1);
      expect(sbom[0]).toMatch(new RegExp(`output:\\s*sbom/${image.split(':')[0]}\\.cdx\\.json\\s*$`, 'm'));
    }
    // HIGH is reported, never a gate: one step per image, each exits 0.
    const high = step(/severity:\s*HIGH\s*$/m);
    expect(high).toHaveLength(2);
    for (const part of high) expect(part).toMatch(/exit-code:\s*'0'/);
    // No Trivy step is allowed to fail quietly, and no step reports HIGH and CRITICAL together outside the gate.
    for (const part of step(/./)) expect(part).not.toMatch(/continue-on-error/);
    expect(step(/severity:\s*\S*,/)).toEqual([]);
    // The SBOM folder exists before Trivy writes to it, and the same step that uses the pinned upload action uploads it.
    expect(images).toMatch(/run:\s*mkdir -p sbom/);
    const upload = steps.filter((part) => /uses:\s*actions\/upload-artifact@[0-9a-f]{40}\b/.test(part));
    expect(upload.filter((part) => /path:\s*sbom\/\s*$/m.test(part))).toHaveLength(1);
  });

  it('CIH-14 accepts a Trivy finding only with a reason above it and an expiry date at most 90 days after it was added', () => {
    const lines = read('.trivyignore').split(/\r?\n/);
    const entries = lines.map((line, index) => ({ line: line.trim(), index })).filter(({ line }) => line && !line.startsWith('#'));
    for (const { line, index } of entries) {
      const match = /^(CVE-\d{4}-\d+|GHSA-[\w-]+)\s+exp:(\d{4}-\d{2}-\d{2})$/.exec(line);
      expect(match, line).not.toBeNull();
      // The comment block right above the entry gives the reason and the date it was added.
      let start = index;
      while (start > 0 && lines[start - 1]?.trim().startsWith('#')) start -= 1;
      const reason = lines.slice(start, index).join('\n');
      expect(reason, line).toMatch(new RegExp(match?.[1] ?? 'none'));
      const added = /Added (\d{4}-\d{2}-\d{2})/.exec(reason)?.[1];
      expect(added, line).toBeDefined();
      const days = (Date.parse(match?.[2] ?? '') - Date.parse(added ?? '')) / 86_400_000;
      expect(days, line).toBeGreaterThan(0);
      expect(days, line).toBeLessThanOrEqual(90);
    }
  });

  it('CIH-03 runs the end-to-end tests through the script and through nothing else, and starts no service in that job or in the load job', () => {
    const e2e = jobBlock('e2e');
    expect(e2e.match(/npm run e2e:disposable/g)).toHaveLength(1);
    expect(e2e).not.toMatch(/playwright test/);
    expect(e2e).not.toMatch(/^\s{4}services:/m);
    expect(e2e).not.toMatch(/\bGITHUB_ENV\b/);
    expect(jobBlock('load')).not.toMatch(/^\s{4}services:/m);
    expect(jobBlock('load')).toMatch(/npm run test:load -w @lsc\/api/);
  });

  it('CIH-04 keeps the Redis service and TEST_REDIS_URL in verify, so that the queue and rate-limit tests run', () => {
    const verify = jobBlock('verify');
    expect(verify).toMatch(/^\s{6}redis:\s*$/m);
    expect(verify).toMatch(/image:\s*redis:7-alpine/);
    expect(verify).toMatch(/TEST_REDIS_URL:\s*redis:\/\/localhost:6379/);
    expect(verify).not.toMatch(/^\s{6}postgres:\s*$/m);
  });

  it('CIH-05 gives verify the 25 minutes that the pull of the image needs, and changes no other limit', () => {
    const limits = (name: string) => jobBlock(name).match(/timeout-minutes:\s*(\d+)/)?.[1];
    expect([limits('verify'), limits('e2e'), limits('load'), limits('mutation')]).toEqual(['25', '20', '20', '45']);
  });

  it('CIH-11 lets the secret scan of a pull request read the PR, in the verify job only, and nothing else is written', () => {
    const verify = jobBlock('verify');
    expect(verify).toMatch(/^\s{4}permissions:\s*\n\s{6}contents: read\s*\n\s{6}pull-requests: read\s*$/m);
    expect(CI_CODE).not.toMatch(/:\s*write\b/);
    for (const name of ['e2e', 'images', 'load', 'mutation']) expect(jobBlock(name)).not.toMatch(/pull-requests/);
  });

  it('CIH-10 gives the step that installs Chromium its own timeout, shorter than the job', () => {
    const e2e = jobBlock('e2e');
    // The steps of a job are the blocks that start with six spaces and a dash.
    const step = e2e.split(/\n {6}- /).find((part) => /Install Chromium for Playwright/.test(part));
    expect(step).toBeDefined();
    const own = step?.match(/timeout-minutes:\s*(\d+)/)?.[1];
    expect(own).toBeDefined();
    expect(Number(own)).toBeLessThan(20);
  });
});

const IGNORED = new Set(['node_modules', 'dist', '.next', 'playwright-report', 'test-results', '.git', '.local', 'coverage']);

/** Every file below a directory of the repository, as a path relative to the root. */
function files(directory: string): string[] {
  const out: string[] = [];
  const walk = (current: string) => {
    for (const name of readdirSync(current)) {
      if (IGNORED.has(name)) continue;
      const full = path.join(current, name);
      if (statSync(full).isDirectory()) walk(full);
      else out.push(rel(full));
    }
  };
  walk(path.join(ROOT, directory));
  return out;
}

describe('the held migration and the end-to-end script', () => {
  const CODE_DIRECTORIES = ['packages/db/src', 'apps/api/src', 'apps/web/src', 'apps/web/e2e', '.github'];
  const isTest = (file: string) => /\.(test|harness)\.ts$/.test(file) || file.startsWith('apps/api/test/');
  const production = CODE_DIRECTORIES.flatMap(files).filter((file) => !isTest(file));
  const tests = ['apps/api/test', 'packages/db/src'].flatMap(files).filter(isTest);
  /** The tests that name the option on purpose, to show that it is refused as an unknown option, and this one. */
  const MENTIONS_ALLOWED = new Set(['apps/api/test/migrate-cli-args.test.ts', 'apps/api/test/ci-hygiene.test.ts']);

  it('CIH-06 has no file called real-hold and no code that names real-hold or --apply-held', () => {
    const all = [...production, ...tests];
    expect(all.filter((file) => /(^|\/)real-hold\./.test(file))).toEqual([]);
    const naming = production.filter((file) => /real-hold|apply-held/i.test(readFileSync(path.join(ROOT, file), 'utf8')));
    expect(naming).toEqual([]);
  });

  it('CIH-07 is named in a test only where the option is shown to be refused', () => {
    const naming = tests.filter((file) => /real-hold|apply-held/i.test(readFileSync(path.join(ROOT, file), 'utf8')));
    expect(naming.filter((file) => !MENTIONS_ALLOWED.has(file))).toEqual([]);
  });

  it('CIH-08 makes the end-to-end database with one call of migrate, and it stops before the held migration', () => {
    const source = read('packages/db/src/cli/e2e-disposable.ts');
    const code = source.split('\n').filter((line) => !line.trimStart().startsWith('//') && !line.trimStart().startsWith('*')).join('\n');
    const calls = code.match(/\bmigrate\(/g) ?? [];
    expect(calls).toHaveLength(1);
    expect(code).toMatch(/await migrate\(adminUrl, \{ stopBeforeHeld: true \}\)/);
    expect(code).not.toMatch(/stopBeforeHeld:\s*false/);
  });

  it('CIH-09 has the script of the workflow where the workflow says it is, and this test is in the configuration without a database', () => {
    expect(JSON.parse(read('package.json')).scripts['e2e:disposable']).toBe('npm run e2e-disposable -w @lsc/db --');
    expect(JSON.parse(read('packages/db/package.json')).scripts['e2e-disposable']).toBe('node src/cli/e2e-disposable.ts');
    expect(read('apps/api/vitest.nodb.config.ts')).toContain("'test/ci-hygiene.test.ts'");
  });
});
