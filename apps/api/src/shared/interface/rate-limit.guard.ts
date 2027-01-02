import { Injectable, SetMetadata, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { Reflector } from '@nestjs/core';
import type { Request } from 'express';
import { RateLimiter, rateLimited } from '../application/rate-limiter';
import { VisitorAddress } from './visitor-address';

export const RATE_LIMIT = 'lsc:rateLimit';

export interface RateLimitMeta {
  limit: number;
  windowSeconds: number;
}

/** Limit for a route by address (e.g. public auth endpoints, webhooks): that of the visitor when the web names it, otherwise that of the connection. Runs before authentication. */
export const RateLimit = (limit: number, windowSeconds: number) => SetMetadata(RATE_LIMIT, { limit, windowSeconds } satisfies RateLimitMeta);

@Injectable()
export class RateLimitGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly limiter: RateLimiter,
    private readonly visitors: VisitorAddress,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const meta = this.reflector.getAllAndOverride<RateLimitMeta | undefined>(RATE_LIMIT, [context.getHandler(), context.getClass()]);
    if (!meta) return true;
    const req = context.switchToHttp().getRequest<Request>();
    const route = `${context.getClass().name}.${context.getHandler().name}`;
    const d = await this.limiter.hit(`route:${route}:${this.visitors.counterOf(req)}`, meta.limit, meta.windowSeconds);
    if (!d.allowed) throw rateLimited(d.retryAfterSeconds);
    return true;
  }
}
