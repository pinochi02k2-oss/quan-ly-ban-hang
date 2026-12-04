/**
 * E2C-01..03: the environment that the end-to-end specs read is the environment that the global setup of Playwright
 * sets (ADR-018 D8.4, step S7c; the contract was broken once: CI run #127 failed with `DATABASE_ADMIN_URL missing`
 * because the allowlist removed a variable that a spec read). A scan of text with no database and no Playwright; it
 * does not run a spec and does not show that a spec passes.
 */
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

const E2E = path.resolve(__dirname, '../../web/e2e');
const read = (file: string) => readFileSync(path.join(E2E, file), 'utf8');
const specs = readdirSync(E2E).filter((file) => file.endsWith('.spec.ts'));
const SETUP = read('global-setup.ts');

/** The names that the specs read through `env('NAME')` or `process.env.NAME`. */
function namesRead(): Set<string> {
  const names = new Set<string>();
  for (const file of specs) {
    const text = read(file);
    for (const match of text.matchAll(/\benv\('([A-Z0-9_]+)'\)/g)) names.add(match[1]!);
    for (const match of text.matchAll(/process\.env\.([A-Z0-9_]+)/g)) names.add(match[1]!);
  }
  return names;
}

/** The names that the global setup puts in `process.env`, in `Object.assign` or by a direct assignment. */
function namesSet(): Set<string> {
  const names = new Set<string>();
  for (const match of SETUP.matchAll(/^\s+(E2E_[A-Z0-9_]+):/gm)) names.add(match[1]!);
  for (const match of SETUP.matchAll(/process\.env\.([A-Z0-9_]+)\s*=/g)) names.add(match[1]!);
  return names;
}

describe('the environment of the end-to-end specs', () => {
  it('E2C-01 every name a spec reads is set by the global setup', () => {
    expect(specs.length).toBeGreaterThan(0);
    const set = namesSet();
    const missing = [...namesRead()].filter((name) => !set.has(name) && name !== 'LSC_E2E_HANDSHAKE');
    expect(missing).toEqual([]);
  });

  it('E2C-02 the admin URL of the specs comes from the handshake, after the marker check, and from nothing else', () => {
    const marker = SETUP.indexOf('await verifyMarker(client, handshake)');
    const assign = SETUP.indexOf('process.env.DATABASE_ADMIN_URL = handshake.adminUrl;');
    expect(marker).toBeGreaterThan(0);
    expect(assign).toBeGreaterThan(marker);
    expect(SETUP.match(/DATABASE_ADMIN_URL\s*=/g)).toHaveLength(1);
  });

  it('E2C-03 the script still gives Playwright no DATABASE_* variable of its own', () => {
    const handshake = readFileSync(path.resolve(__dirname, '../../../packages/db/src/e2e-handshake.ts'), 'utf8');
    expect(handshake).toMatch(/upper\.startsWith\('DATABASE_'\)/);
  });

  it('E2C-04 no spec starts the worker or the API itself, and none passes its own environment on: the guard does, from the handshake', () => {
    for (const file of specs) {
      const text = read(file);
      expect(text, file).not.toMatch(/dist\/worker\.js|dist\/main\.js/);
      expect(text, file).not.toMatch(/\.\.\.process\.env/);
    }
    const approval = read('approval.spec.ts');
    expect(approval).toMatch(/e2e-guard\.js'\), 'worker'\]/);
    expect(approval).toMatch(/guard\.apiEnvironment\(/);
  });
});
