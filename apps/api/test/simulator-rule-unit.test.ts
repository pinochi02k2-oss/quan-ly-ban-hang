import { randomBytes } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import { loadConfig, type AppConfig } from '../src/config';
import { EnvironmentMismatch, SimulatorRule } from '../src/shared/infrastructure/simulator-rule';

/** SIM-05 and SIM-08, with no database: who may simulate what (STEP_13I_PLAN §2.2). */
const key = () => randomBytes(32).toString('base64');
const env = (set: Record<string, string | undefined>) => ({
  DATABASE_URL: 'postgres://lsc_app@db.invalid/lsc',
  REDIS_URL: 'redis://redis.invalid',
  JWT_SECRET: key(),
  TOTP_ENCRYPTION_KEY: key(),
  PII_ENCRYPTION_KEY: key(),
  PII_HMAC_KEY: key(),
  CREDENTIAL_ENCRYPTION_KEY: key(),
  DATA_KEKS: `k1:${key()}`,
  ...set,
});

const FOUR = ['carrier', 'webhook_source', 'messaging', 'ai'];
const NEVER_ON_STAGING = ['kms', 'audit-anchor', 'a port that somebody adds later'];
const ALL = [...FOUR, ...NEVER_ON_STAGING];

const NODE = ['development', 'test', 'production'] as const;
const APP = [undefined, 'staging', 'production', 'development', 'test', 'Staging', ''] as const;
const LABEL = ['development', 'test', 'staging', 'production', undefined] as const;

type Outcome = 'invalid configuration' | 'does not start' | readonly string[];
/** The table of the plan, written down once more and not computed from the code. */
function expected(node: (typeof NODE)[number], appEnv: (typeof APP)[number], label: (typeof LABEL)[number]): Outcome {
  if (appEnv === undefined) return node === 'production' ? [] : ALL;
  if (appEnv !== 'staging' && appEnv !== 'production') return 'invalid configuration';
  if (node !== 'production') return 'invalid configuration';
  if (label !== appEnv) return 'does not start';
  return appEnv === 'staging' ? FOUR : [];
}

describe('who may bind a simulator (SIM-05)', () => {
  const pairs = NODE.flatMap((node) => APP.flatMap((app) => LABEL.map((label) => [node, app, label] as const)));

  it.each(pairs)('SIM-05 NODE_ENV=%s, APP_ENV=%s, label %s', async (node, appEnv, label) => {
    const readLabel = vi.fn(() => Promise.resolve(label));
    const outcome = await (async (): Promise<Outcome> => {
      let config: AppConfig;
      try {
        config = loadConfig(env({ NODE_ENV: node, APP_ENV: appEnv }));
      } catch (err) {
        expect((err as Error).message).toMatch(/APP_ENV/);
        return 'invalid configuration';
      }
      try {
        const rule = await SimulatorRule.of(config, readLabel);
        return ALL.filter((port) => rule.allows(port));
      } catch (err) {
        expect(err).toBeInstanceOf(EnvironmentMismatch);
        return 'does not start';
      }
    })();
    expect(outcome).toEqual(expected(node, appEnv, label));
    expect(readLabel).toHaveBeenCalledTimes(appEnv === undefined || outcome === 'invalid configuration' ? 0 : 1);
  });

  it('SIM-05 a label that cannot be read refuses the start: nothing falls back to one of the two answers', async () => {
    const config = loadConfig(env({ NODE_ENV: 'production', APP_ENV: 'staging' }));
    await expect(SimulatorRule.of(config, () => Promise.reject(new Error('connection refused')))).rejects.toThrow('connection refused');
  });

  it('SIM-05 the refusal names both words and nothing else of the configuration', async () => {
    const set = env({ NODE_ENV: 'production', APP_ENV: 'staging' });
    const text = async (label: string | undefined) => {
      try {
        await SimulatorRule.of(loadConfig(set), () => Promise.resolve(label));
        return 'started';
      } catch (err) {
        return (err as Error).message;
      }
    };
    expect(await text('production')).toBe('APP_ENV is "staging", but the database is labelled "production" (deployment_environment). Nothing was started.');
    expect(await text(undefined)).toBe('APP_ENV is "staging", but the database has no label (deployment_environment). Nothing was started.');
  });
});

describe('the settings of staging (SIM-08)', () => {
  const root = resolve(__dirname, '../../..');
  const read = (file: string) => readFileSync(join(root, 'infra/staging', file), 'utf8');

  it('SIM-08 whatever runs the image of the API gets APP_ENV=staging next to NODE_ENV=production', () => {
    const shared = /app_environment = \[([\s\S]*?)\n {2}\]/.exec(read('ecs.tf'))![1]!;
    expect(shared).toMatch(/name = "NODE_ENV", value = "production"/);
    expect(shared).toMatch(/name = "APP_ENV", value = "staging"/);
    const tasks = read('ecs.tf').split('resource "aws_ecs_task_definition"').slice(1).filter((t) => /local\.api_image/.test(t));
    expect(tasks).toHaveLength(4); // API, worker, one-off and bootstrap
    for (const t of tasks) expect(t).toMatch(/environment\s*=\s*(concat\()?local\.app_environment/);

    const files = readdirSync(join(root, 'infra/staging')).filter((f) => f.endsWith('.tf'));
    const lines = files.flatMap((f) => read(f).split('\n').filter((l) => l.includes('NODE_ENV=production')));
    expect(lines).toHaveLength(1); // the jobs host writes its own environment file
    expect(lines[0]).toContain('NODE_ENV=production\\nAPP_ENV=staging\\n');
  });
});
