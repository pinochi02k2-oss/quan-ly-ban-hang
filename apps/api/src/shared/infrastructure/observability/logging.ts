import { randomUUID } from 'node:crypto';
import type { IncomingMessage } from 'node:http';
import type { DynamicModule } from '@nestjs/common';
import { LoggerModule } from 'nestjs-pino';
import type { DestinationStream } from 'pino';

/**
 * Structured JSON logs (pino). Request bodies and query values are never logged. Secrets and PII are
 * redacted from anything that is (SECURITY_AND_PRIVACY.md §3.4). Every line carries the request id and the trace id (ADR-022 WO-2), plus tenantId and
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

/** Headers a request line may carry. Any other header is left out: a Referer can hold a search, X-Forwarded-For the visitor's address, a custom header anything. */
const LOGGED_HEADERS = ['host', 'user-agent', 'content-type', 'content-length', 'authorization'] as const;

/** `name=…` with a plain name. Anything else may be (part of) a value, as in `?q=Tom&Jerry`, so it prints as `[other]`. */
const NAMED = /^([A-Za-z][A-Za-z_]{0,39})=/;

/** What pino-http hands to a custom `req` serializer: its own serialised request, with the full URL and every header. */
interface SerializedRequest {
  id?: unknown;
  method?: string;
  url?: string;
  headers?: Record<string, unknown>;
  remoteAddress?: string;
}

/**
 * The request as logged: the path without its query, and the query's parameter names only. Searches
 * such as `?phone=` or `?q=` hold a customer's phone or name, which no redaction path can find inside a URL.
 */
export function serializeRequest(req: SerializedRequest) {
  const url = req.url ?? '';
  const cut = url.indexOf('?');
  const parts = cut < 0 ? [] : url.slice(cut + 1).split('&').filter(Boolean);
  const headers = req.headers ?? {};
  return {
    id: req.id,
    method: req.method,
    url: cut < 0 ? url : url.slice(0, cut),
    query: [...new Set(parts.map((p) => NAMED.exec(p)?.[1] ?? '[other]'))],
    headers: Object.fromEntries(LOGGED_HEADERS.filter((h) => headers[h] !== undefined).map((h) => [h, headers[h]])),
    remoteAddress: req.remoteAddress,
  };
}

/** pino-http already declares `req.id`; our request-id middleware sets it before logging starts. */
type AuthenticatedRequest = IncomingMessage & { traceId?: string; auth?: { tenantId?: string; userId?: string } };

export function loggingModule(opts: { level: string; destination?: DestinationStream }): DynamicModule {
  const options = {
    level: opts.level,
    serializers: { req: serializeRequest },
    redact: { paths: REDACT_PATHS, censor: '[REDACTED]' },
    genReqId: (req: IncomingMessage) => req.id ?? randomUUID(),
    customProps: (req: IncomingMessage) => {
      const { auth, traceId } = req as AuthenticatedRequest;
      return { traceId, tenantId: auth?.tenantId, userId: auth?.userId };
    },
  };
  return LoggerModule.forRoot({ pinoHttp: opts.destination ? [options, opts.destination] : options });
}
