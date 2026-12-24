import { Injectable, Logger, SetMetadata, type CallHandler, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { HTTP_CODE_METADATA } from '@nestjs/common/constants';
import { Reflector } from '@nestjs/core';
import type { Request, Response } from 'express';
import { from, lastValueFrom, type Observable } from 'rxjs';
import type { AuthContext } from '../domain/auth-context';
import { Idempotency } from '../application/idempotency';
import { unauthenticated } from '../application/errors';
import { isOutcomeUnknown } from '../application/transaction';

export const IDEMPOTENT = 'lsc:idempotent';

/**
 * Requires an Idempotency-Key header; repeats replay the first response (API_SPECIFICATION.md §1). A repeat has the same
 * route, path parameters and body. The query string and headers are not covered, so what an idempotent route does must not
 * depend on them (IDEM-10).
 */
export const Idempotent = () => SetMetadata(IDEMPOTENT, true);

@Injectable()
export class IdempotencyInterceptor implements NestInterceptor {
  private readonly logger = new Logger('Idempotency');

  constructor(
    private readonly reflector: Reflector,
    private readonly idempotency: Idempotency,
  ) {}

  intercept(context: ExecutionContext, next: CallHandler): Observable<unknown> {
    const handler = context.getHandler();
    if (!this.reflector.get<boolean | undefined>(IDEMPOTENT, handler)) return next.handle();
    return from(this.run(context, next));
  }

  private async run(context: ExecutionContext, next: CallHandler<unknown>): Promise<unknown> {
    const http = context.switchToHttp();
    const req = http.getRequest<Request & { auth?: AuthContext; id?: unknown }>();
    const res = http.getResponse<Response>();
    const auth = req.auth;
    if (!auth) throw unauthenticated();
    const scope = { tenantId: auth.tenantId, userId: auth.userId };
    const route = `${req.method} ${req.route ? String((req.route as { path?: unknown }).path) : req.path}`;
    const key = req.header('idempotency-key');
    const status =
      this.reflector.get<number | undefined>(HTTP_CODE_METADATA, context.getHandler()) ?? (req.method === 'POST' ? 201 : 200);

    const begun = await this.idempotency.begin(scope, route, req.params, key, req.body);
    if (begun.kind === 'replay') {
      res.setHeader('Idempotent-Replayed', 'true');
      res.status(begun.status);
      return begun.body;
    }
    // The caller gets the outcome of the operation, never that of the key (IDEM-12).
    const keyChange = (change: Promise<void>) =>
      change.catch((err: unknown) => this.logger.error({ requestId: req.id, err: err instanceof Error ? err.stack : String(err) }));
    let body: unknown;
    try {
      body = await lastValueFrom(next.handle(), { defaultValue: undefined });
    } catch (err) {
      // Nothing was stored, so a repeat may use the key. If nobody can tell, it stays taken: a repeat could do everything twice.
      if (!isOutcomeUnknown(err)) await keyChange(this.idempotency.release(scope, route, key!));
      throw err;
    }
    // The operation is stored. If its answer cannot be kept, the key stays taken for the same reason, until it expires.
    await keyChange(this.idempotency.complete(scope, route, key!, status, body));
    return body;
  }
}
