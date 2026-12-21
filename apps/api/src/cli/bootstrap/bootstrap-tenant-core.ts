/**
 * The first shop and its owner on staging (docs/STAGING_RUNBOOK.md §6.1). The CLI is `bootstrap-tenant.ts`; it runs in
 * the API image as the `bootstrap` one-off task, as the superuser of DATABASE_ADMIN_URL, like the seed and the drill.
 *
 * It uses the platform's own provisioning (`createUser`, `provisionTenant`: the SQL function platform_provision_tenant
 * copies the system roles and their permissions, makes the owner a `shop_owner` member and writes `tenant.provisioned`
 * and the Z-2 role-change record), adds one `tenant.bootstrapped` audit record, and then creates the shop's first data
 * key through the application's own key ring (ADR-014), committed in its own transaction as the key ring always does.
 *
 * The owner's password is never an argument and is never printed: it comes from BOOTSTRAP_OWNER_PASSWORD, which the
 * task definition fills from Secrets Manager (see the Task Record docs/tasks/2026-12-21-staging-bootstrap-tenant.md).
 *
 * Refusals (BootstrapRefused, exit 3), before anything is written: the database is labelled `production` (or anything
 * but `staging`, `development`, `test`) or carries no label; the slug is taken; the e-mail is already a user (case ignored). An advisory lock serializes two runs.
 */
import type pg from 'pg';
import { z } from 'zod';
import { createUser, provisionTenant } from '../../modules/tenancy/infrastructure/provisioning';

export const PASSWORD_ENV = 'BOOTSTRAP_OWNER_PASSWORD';
const FLAGS = { '--slug': 'slug', '--name': 'name', '--owner-email': 'ownerEmail', '--owner-name': 'ownerName' } as const;
type Flag = keyof typeof FLAGS;
const LOCK_KEY = 'lsc.bootstrap-tenant';
/** The only labels it writes under (an allow-list, as the ONE-06 drill's): `production` and any new label are refused. */
export const ALLOWED_ENVIRONMENTS = ['staging', 'development', 'test'] as const;

export const USAGE = `usage: bootstrap-tenant.js --slug SLUG --name "SHOP NAME" --owner-email EMAIL --owner-name "OWNER NAME" (password from ${PASSWORD_ENV})`;

/** The same limits as the database (tenants.slug, tenants.name, users.display_name), checked first so a refusal names the field. */
const input = z.object({
  slug: z.string().regex(/^[a-z0-9][a-z0-9-]{1,62}$/, 'slug: 2–63 characters, a-z, 0-9 and -, not starting with -'),
  name: z.string().trim().min(1, 'name must not be empty').max(200, 'name: at most 200 characters'),
  ownerEmail: z.string().trim().toLowerCase().max(254, 'owner-email: at most 254 characters').pipe(z.email('owner-email is not an e-mail address')),
  ownerName: z.string().trim().min(1, 'owner-name must not be empty').max(200, 'owner-name: at most 200 characters'),
  password: z
    .string({ error: `${PASSWORD_ENV} must be set (from Secrets Manager; never an argument)` })
    .min(16, `${PASSWORD_ENV} must have at least 16 characters`)
    .max(1024, `${PASSWORD_ENV} must have at most 1024 characters`)
    .refine((p) => p.trim() === p, `${PASSWORD_ENV} must not start or end with white space`),
});
export type BootstrapInput = z.infer<typeof input>;

export class BootstrapUsageError extends Error {}

export class BootstrapRefused extends Error {
  constructor(
    readonly code: 'ENVIRONMENT' | 'SLUG_TAKEN' | 'EMAIL_TAKEN',
    message: string,
  ) {
    super(message);
  }
}

/**
 * Parses `--flag value` pairs (each flag once, all four required) and the password from the environment. A refusal never
 * echoes a value: an unknown argument may be a pasted secret, and the e-mail is personal data.
 */
export function parseBootstrapArgs(argv: readonly string[], env: Readonly<Record<string, string | undefined>>): BootstrapInput {
  const raw: Record<string, string> = {};
  for (let i = 0; i < argv.length; i += 2) {
    const flag = argv[i]!;
    const value = argv[i + 1];
    if (!Object.hasOwn(FLAGS, flag) || value === undefined) throw new BootstrapUsageError(`unknown or incomplete argument at position ${i + 1}; ${USAGE}`);
    const key = FLAGS[flag as Flag];
    if (key in raw) throw new BootstrapUsageError(`${flag} given twice`);
    raw[key] = value;
  }
  const missing = (Object.keys(FLAGS) as Flag[]).filter((f) => !(FLAGS[f] in raw));
  if (missing.length > 0) throw new BootstrapUsageError(`missing ${missing.join(', ')}; ${USAGE}`);
  const parsed = input.safeParse({ ...raw, password: env[PASSWORD_ENV] });
  if (!parsed.success) throw new BootstrapUsageError(parsed.error.issues.map((i) => i.message).join('; '));
  return parsed.data;
}

/** The checks and the writes, inside the caller's transaction. Refuses before the first write. */
export async function bootstrapInTransaction(c: pg.ClientBase, i: BootstrapInput): Promise<{ tenantId: string; slug: string }> {
  await c.query('SELECT pg_advisory_xact_lock(hashtext($1))', [LOCK_KEY]);
  const env = (await c.query<{ environment: string }>('SELECT environment FROM public.deployment_environment')).rows;
  if (env.length !== 1) throw new BootstrapRefused('ENVIRONMENT', `deployment_environment must hold exactly one row (found ${env.length})`);
  const label = env[0]!.environment;
  if (!(ALLOWED_ENVIRONMENTS as readonly string[]).includes(label)) {
    throw new BootstrapRefused('ENVIRONMENT', `the database is labelled ${label === 'production' ? 'production' : 'with another label'}: this tool works only under ${ALLOWED_ENVIRONMENTS.join(', ')}`);
  }
  if ((await c.query('SELECT 1 FROM public.tenants WHERE slug = $1', [i.slug])).rowCount) throw new BootstrapRefused('SLUG_TAKEN', `the slug ${i.slug} is taken`);
  if ((await c.query('SELECT 1 FROM public.users WHERE lower(email) = $1', [i.ownerEmail])).rowCount) {
    throw new BootstrapRefused('EMAIL_TAKEN', 'the owner e-mail is already a user (not printed): give another, or add that user to a shop in the application');
  }

  const ownerUserId = await createUser(c, { email: i.ownerEmail, displayName: i.ownerName, password: i.password });
  const tenantId = await provisionTenant(c, { slug: i.slug, name: i.name, ownerUserId });
  await c.query(
    `INSERT INTO audit_logs (tenant_id, actor_user_id, action, entity_type, entity_id, data) VALUES ($1::uuid, NULL, 'tenant.bootstrapped', 'tenant', $1::text, $2::jsonb)`,
    [tenantId, JSON.stringify({ via: 'bootstrap-tenant', principal: 'system:provisioning', ownerUserId })],
  );
  return { tenantId, slug: i.slug };
}

/** One transaction for the checks and the writes; then the shop's first data key, committed by the key ring itself. */
export async function bootstrapTenant(admin: pg.Pool, keys: { ensure(tenantId: string): Promise<void> }, i: BootstrapInput): Promise<{ tenantId: string; slug: string }> {
  const c = await admin.connect();
  let result: { tenantId: string; slug: string };
  try {
    await c.query('BEGIN');
    result = await bootstrapInTransaction(c, i);
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    c.release();
  }
  await keys.ensure(result.tenantId);
  return result;
}
