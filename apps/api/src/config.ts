import { z } from 'zod';

const schema = z.object({
  NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
  PORT: z.coerce.number().int().positive().default(3000),
  LOG_LEVEL: z.enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent']).default('info'),
  DATABASE_URL: z.string().min(1),
  /** Redis for BullMQ queues and rate limits. Required in production; optional in development/tests. */
  REDIS_URL: z.string().min(1).optional(),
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
  ACCESS_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().max(3600).default(900),
  REFRESH_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().default(60 * 60 * 24 * 14),
  MFA_TOKEN_TTL_SECONDS: z.coerce.number().int().positive().max(900).default(300),
});

export type AppConfig = z.infer<typeof schema>;

export const APP_CONFIG = Symbol('APP_CONFIG');

export function loadConfig(env: NodeJS.ProcessEnv = process.env): AppConfig {
  const result = schema.safeParse(env);
  if (!result.success) {
    const issues = result.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; ');
    throw new Error(`Invalid configuration: ${issues}`);
  }
  if (result.data.NODE_ENV === 'production' && !result.data.REDIS_URL) {
    throw new Error('REDIS_URL is required in production');
  }
  if (result.data.NODE_ENV === 'production' && /postgres:\/\/postgres[:@]/.test(result.data.DATABASE_URL)) {
    throw new Error('DATABASE_URL must use the least-privilege lsc_app role, not the superuser');
  }
  return result.data;
}
