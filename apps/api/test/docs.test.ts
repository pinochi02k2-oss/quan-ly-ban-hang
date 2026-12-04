import { existsSync, readdirSync, readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import { CONFIG_KEYS } from '../src/config';

/** 10.8: documentation that drifts from the code fails the build. */
const root = resolve(__dirname, '../../..');
const read = (p: string) => readFileSync(join(root, p), 'utf8');
const markdown = (dir: string): string[] =>
  readdirSync(join(root, dir), { withFileTypes: true }).flatMap((e) => {
    const p = join(dir, e.name);
    return e.isDirectory() ? markdown(p) : e.name.endsWith('.md') ? [p] : [];
  });
const docs = ['README.md', 'PROJECT_STATUS.md', 'CLAUDE.md', ...markdown('docs')];

describe('documentation stays in sync with the code (10.8)', () => {
  it('DOC-01 .env.example documents every configuration key and every variable the code reads', () => {
    const example = read('.env.example');
    const documented = new Set([...example.matchAll(/^#?\s?([A-Z][A-Z0-9_]+)=/gm)].map((m) => m[1]));
    const readByCode = new Set<string>();
    const scan = (dir: string) => {
      for (const e of readdirSync(join(root, dir), { withFileTypes: true })) {
        const p = join(dir, e.name);
        if (e.isDirectory()) scan(p);
        else if (e.name.endsWith('.ts')) for (const m of read(p).matchAll(/process\.env\.([A-Z][A-Z0-9_]+)/g)) readByCode.add(m[1]!);
      }
    };
    scan('apps/api/src');
    const missing = [...CONFIG_KEYS, ...readByCode].filter((k) => !documented.has(k));
    expect(missing).toEqual([]);
  });

  it('DOC-02 every ADR is listed in the ADR index with a status, and every listed ADR exists', () => {
    const dir = 'docs/ARCHITECTURE_DECISION_RECORDS';
    const files = readdirSync(join(root, dir)).filter((f) => /^ADR-\d{3}-.+\.md$/.test(f));
    const index = read(`${dir}/README.md`);
    for (const f of files) {
      expect(index, `${f} missing from the ADR index`).toContain(`(${f})`);
      expect(read(`${dir}/${f}`), `${f} has no status line`).toMatch(/\*\*Status:\*\*\s*(Proposed|Accepted|Superseded|Deprecated)/);
    }
    for (const m of index.matchAll(/\((ADR-[^)]+\.md)\)/g)) expect(files, `index links a missing ${m[1]}`).toContain(m[1]);
  });

  it('DOC-03 every relative link in the documentation points to an existing file', () => {
    const broken: string[] = [];
    for (const doc of docs) {
      const text = read(doc).replace(/```[\s\S]*?```/g, '');
      for (const m of text.matchAll(/\]\(([^)\s]+)\)/g)) {
        const target = m[1]!.split('#')[0]!;
        if (!target || /^[a-z]+:/i.test(target)) continue; // in-page anchor or external URL
        if (!existsSync(resolve(root, dirname(doc), target))) broken.push(`${doc} → ${m[1]}`);
      }
    }
    expect(broken).toEqual([]);
  });

  it('DOC-04 every `npm run` command in the README and the runbooks exists', () => {
    const scripts = new Set(Object.keys((JSON.parse(read('package.json')) as { scripts: Record<string, string> }).scripts));
    const api = new Set(Object.keys((JSON.parse(read('apps/api/package.json')) as { scripts: Record<string, string> }).scripts));
    const unknown: string[] = [];
    for (const doc of ['README.md', 'docs/DEPLOYMENT_AND_OPERATIONS.md']) {
      for (const m of read(doc).matchAll(/npm run ([a-z][a-z0-9:-]*)( -w @lsc\/api)?/g)) {
        const ok = m[2] ? api.has(m[1]!) : scripts.has(m[1]!);
        if (!ok) unknown.push(`${doc}: npm run ${m[1]}${m[2] ?? ''}`);
      }
    }
    expect(unknown).toEqual([]);
  });
});
