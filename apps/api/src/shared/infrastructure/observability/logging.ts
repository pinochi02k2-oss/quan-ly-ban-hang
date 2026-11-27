import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { DynamicModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { DestinationStream } from 'pino';

/**
 * Structured JSON logs (pino). Request bodies are never logged. Secrets and PII are redacted from
 * anything that is (SECURITY_AND_PRIVACY.md §3.4). Every line carries requestId, plus tenantId and
 * userId once the request is authenticated (never e-mail, phone or address).
 */
export const REDACT_PATHS = [
  'req.headers.authorization',
  'req.headers.cookie',
  'req.headers["x-api-key"]',
  'res.headers["set-cookie"]',
  '*.password',
  '*.passwordHash',
  '*.refreshToken',
  '*.accessToken',
  '*.mfaToken',
  '*.totpSecret',
  '*.secret',
  '*.phone',
  '*.email',
  '*.address',
];

/** pino-http already declares `req.id`; our request-id middleware sets it before logging starts. */
type AuthenticatedRequest = IncomingMessage & { auth?: { tenantId?: string; userId?: string } };

export function loggingModule(opts: { level: string; destination?: DestinationStream }): DynamicModule {
  const options = {
    level: opts.level,
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    genReqId: (req: IncomingMessage) => req.id ?? randomUUID(),
    customProps: (req: IncomingMessage) => {
      const auth = (req as AuthenticatedRequest).auth;
      return { tenantId: auth?.tenantId, userId: auth?.userId };
    },
  };
  return LoggerModule.forRoot({ pinoHttp: opts.destination ? [options, opts.destination] : options });
}
