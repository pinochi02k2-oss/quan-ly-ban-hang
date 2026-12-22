import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import type { NestExpressApplication } from '@nestjs/platform-express';
import type { NextFunction, Request, Response } from 'express';
import { Logger } from 'nestjs-pino';
import { runInTrace } from './shared/application/trace-context';
import { API_PREFIX } from './shared/interface/openapi';
import { ProblemDetailsFilter } from './shared/interface/problem-details.filter';

const REQUEST_ID = /^[A-Za-z0-9._-]{8,64}$/;
/** The largest input is a 2 MB statement or carrier file sent as a JSON string (plus escaping). */
export const BODY_LIMIT = '3mb';

/** HTTP hardening, request IDs, structured logging, route prefix and error rendering — shared by main.ts and tests. */
export function configureApp(app: INestApplication): INestApplication {
  const express = app as NestExpressApplication;
  express.disable('x-powered-by');
  // SR-05: Express accepts 100 kB of JSON by default, below the 2 MB statements and carrier files the API
  // validates. The limit matches the largest accepted input; anything bigger is refused with 413.
  express.useBodyParser('json', { limit: BODY_LIMIT });
  express.useBodyParser('urlencoded', { limit: BODY_LIMIT, extended: false });
  app.useLogger(app.get(Logger));
  app.setGlobalPrefix(API_PREFIX, { exclude: ['health'] });
  app.use((req: Request & { id?: string; traceId?: string }, res: Response, next: NextFunction) => {
    const incoming = req.header('x-request-id');
    req.id = incoming && REQUEST_ID.test(incoming) ? incoming : randomUUID();
    res.setHeader('X-Request-Id', req.id);
    res.setHeader('X-Content-Type-Options', 'nosniff');
    res.setHeader('Referrer-Policy', 'no-referrer');
    res.setHeader('Cache-Control', 'no-store');
    // SR-02: TLS terminates in front of the API in production; browsers must never fall back to HTTP.
    if (process.env.NODE_ENV === 'production') res.setHeader('Strict-Transport-Security', 'max-age=31536000; includeSubDomains');
    // ADR-022 WO-2: the trace id is always ours. The client chooses X-Request-Id, so it may hold a phone number, and
    // the trace reaches the audit log, where nothing can be erased.
    req.traceId = randomUUID();
    runInTrace({ traceId: req.traceId, eventId: null }, next);
  });
  app.useGlobalFilters(new ProblemDetailsFilter());
  app.enableShutdownHooks();
  return app;
}
