# Task Record: request logs without query values

Date: 2026-12-22. Branch: `fix/request-log-query`, from `origin/main` at `0a17d50`. Requested by the coordinating session as a separate fix. No migration, no route change.

## Problem
pino-http's default serializer logs the full URL, the parsed query and every request header. A search such as `?phone=` or `?q=` therefore wrote a customer's phone or name to the API's logs. `REDACT_PATHS` did not help: `*.phone` matches one level only, and no path can redact part of a URL.

## What was built
- `serializeRequest` in `apps/api/src/shared/infrastructure/observability/logging.ts`, set as the `req` serializer. A request line now holds:
  - the request id, the method, the path without its query, and the client address;
  - the query's parameter names, deduplicated; anything that is not `plain_name=…` prints as `[other]`, because it may be a value (`?0987…`, or `?q=Tom&Jerry` without encoding);
  - an allow-list of headers: `host`, `user-agent`, `content-type`, `content-length`, `x-forwarded-for`, `authorization` (still printed as `[REDACTED]`).
- No longer logged: query values, route parameters (they are in the path), the remote port, and every other header, including `Referer` and cookies.
- `vitest.nodb.config.ts`: the new test, and the SWC plugin `vitest.config.ts` already uses (the test starts a NestJS application with decorators).
- Docs: SECURITY_AND_PRIVACY §3.4, TEST_STRATEGY (LOG-02).

## Also checked
- **`Referer`:** the API logged it with all other headers; now left out. The API and the web app also send `Referrer-Policy: no-referrer`.
- **The web app's own logs:** by reading the code, `apps/web` has no `console` or pino call and no instrumentation hook, and its page addresses carry statuses, ids, a carrier code, flags and a cursor, not phone or name searches.
- **`infra/staging`:** a text search found no access-log configuration.

## Limits
- Log lines written before this change are not cleaned.
- A value placed in the path itself, in `User-Agent` or in a client-supplied `X-Request-Id` is still logged.
- An access log of a proxy or load balancer, if one is enabled later, would hold the full URL.
- `tracing.ts` turns on HTTP instrumentation when `OTEL_EXPORTER_OTLP_ENDPOINT` is set. Its spans can hold the query. Not checked: whether any environment sets it. Clean the spans before anyone does.
- An error's stack is logged for a 5xx. A database error that quotes its input would carry that input. The query schemas were not audited for this.

## Tests actually executed
In this worktree (no PostgreSQL):
- LOG-02 before the fix: 7 failed of 7, on the phone, the name and the headers in real log lines. After: 8 passed. The eighth case (an unencoded `&`) was added after the review; it was not run against the old code.
- No-database suite: 17 files, 239 tests passed.
- `npm run typecheck`: passed. `eslint` on the changed code files: no findings.
- A read-only Sonnet review found no HIGH or MEDIUM point and four LOW ones; the first was fixed, the others are worked into this record.

**Not run here:** `observability.test.ts` (LOG-01, needs a database) and the full API suite.
