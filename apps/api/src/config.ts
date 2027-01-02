import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  /**
   * Which deployment this is (ADR-010). Only with NODE_ENV=production, and the database must carry the same label, or nothing starts. Only
   * "staging" allows simulators, and only four kinds (SimulatorRule). Unset: NODE_ENV=production refuses every simulator.
   */
  APP_ENV: z.enum(['staging', 'production']).optional(),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1),
  /** Redis for BullMQ queues and rate limits. Required in production; optional in development/tests. */
  REDIS_URL: z.string().min(1).optional(),
  /**
   * Shared with the web. With it the API believes the visitor's address that the web passes on, so limits count visitors
   * (SECURITY_AND_PRIVACY §3.1). Unset: every visitor counts as the web itself.
   */
  WEB_API_SECRET: z.string().min(32, 'must be at least 32 characters').optional(),
  JWT_SECRET: z.string().min(32, 'must be at least 32 characters'),
  TOTP_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
  /** Column encryption of customer PII (phones, address lines). 32 bytes, base64. */
  PII_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
  /** Keyed hash for PII lookups (find by phone). 32 bytes, base64; must differ from PII_ENCRYPTION_KEY. */
  PII_HMAC_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
  /** Integration secrets in the credential vault (tokens, webhook secrets). 32 bytes, base64. */
  CREDENTIAL_ENCRYPTION_KEY: z
    .string()
    .refine((v) => Buffer.from(v, 'base64').length === 32, 'must be 32 bytes, base64-encoded'),
  /** ADR-014: who wraps the per-tenant data keys. "simulated" is the KMS simulator (never in production). */
  KMS_PROVIDER: z.enum(['local', 'simulated']).default('local'),
  /** Local KEKs, "id:base64[,id:base64…]", the first active (older ones kept to unwrap until re-wrapped). Required in production with the local provider. */
  DATA_KEKS: z
    .string()
    .regex(/^[A-Za-z0-9_-]{1,40}:[A-Za-z0-9+/=]{43,44}(,[A-Za-z0-9_-]{1,40}:[A-Za-z0-9+/=]{43,44})*$/, 'must be id:base64 pairs of 32-byte keys')
    .optional(),
  /**
   * ADR-015: where the audit head is anchored. "simulated" is a write-once file store on this host (never in
   * production); "disabled" switches anchoring off. Unset: simulated outside production, disabled in production
   * until a real write-once store is chosen with the hosting.
   */
  AUDIT_ANCHOR_STORE: z.enum(['simulated', 'disabled']).optional(),
  AUDIT_ANCHOR_DIR: z.string().min(1).default('.local/audit-anchors'),
  /**
   * ADR-022 WO-4: whether this worker schedules `carrier.lookups_due` itself, beside the D2 host's timer. A word and not a
   * boolean, because the usual conversion reads the text "false" as true.
   */
  CARRIER_LOOKUP_SCHEDULE: z.enum(['on', 'off']).default('off'),
  /**
   * ADR-022 WO-3 point 3: database connections of the worker process. The API and the commands keep 10. The worker refuses to
   * start when its jobs and two spare connections do not fit. 100 is PostgreSQL's default for the whole server.
   */
  WORKER_DATABASE_POOL_MAX: z.coerce.number().int().min(1).max(100).default(14),
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().max(3600).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 24 * 14),
  MFA_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().max(900).default(300),
});

/** Every configuration key (DOC-01 checks that .env.example documents each one). */
export const CONFIG_KEYS = Object.keys(schema.shape);

export type AppConfig = Omit<z.infer<typeof schema>, 'AUDIT_ANCHOR_STORE'> & { AUDIT_ANCHOR_STORE: 'simulated' | 'disabled' };

export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = schema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  if (result.data.APP_ENV && result.data.NODE_ENV !== 'production') {
    throw new Error('Invalid configuration: APP_ENV: names a deployment, so it needs NODE_ENV=production');
  }
  if (result.data.NODE_ENV === 'production' && !result.data.REDIS_URL) {
    throw new Error('REDIS_URL is required in production');
  }
  if (result.data.NODE_ENV === 'production' && /postgres:\/\/postgres[:@]/.test(result.data.DATABASE_URL)) {
    throw new Error('DATABASE_URL must use the least-privilege lsc_app role, not the superuser');
  }
  if (result.data.NODE_ENV === 'production' && result.data.KMS_PROVIDER === 'local' && !result.data.DATA_KEKS) {
    throw new Error('DATA_KEKS is required in production (a key-encryption key not derived from PII_ENCRYPTION_KEY)');
  }
  return { ...result.data, AUDIT_ANCHOR_STORE: result.data.AUDIT_ANCHOR_STORE ?? (result.data.NODE_ENV === 'production' ? 'disabled' : 'simulated') };
}
