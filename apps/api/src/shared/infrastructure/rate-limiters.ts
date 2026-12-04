import type { OnModuleDestroy } from '@nestjs/common';
import { Redis } from 'ioredis';
import type { Clock } from '../application/clock';
import { RateLimiter, type RateDecision } from '../application/rate-limiter';

/** Single-process limiter for development and tests. Not shared across instances. */
export class MemoryRateLimiter extends RateLimiter {
  private readonly windows = new Map<string, { start: number; count: number }>();

  constructor(private readonly clock: Clock) {
    super();
  }

  private current(key: string, windowSeconds: number): { start: number; count: number } {
    const now = this.clock.now();
    const w = this.windows.get(key);
    if (!w || now - w.start >= windowSeconds * 1000) {
      const fresh = { start: now, count: 0 };
      this.windows.set(key, fresh);
      return fresh;
    }
    return w;
  }

  private decision(w: { start: number; count: number }, limit: number, windowSeconds: number): RateDecision {
    const retry = Math.max(1, Math.ceil((w.start + windowSeconds * 1000 - this.clock.now()) / 1000));
    return { allowed: w.count <= limit, count: w.count, retryAfterSeconds: retry };
  }

  hit(key: string, limit: number, windowSeconds: number): Promise<RateDecision> {
    const w = this.current(key, windowSeconds);
    w.count++;
    return Promise.resolve(this.decision(w, limit, windowSeconds));
  }

  peek(key: string, windowSeconds: number): Promise<RateDecision & { limitUnknown: true }> {
    const w = this.current(key, windowSeconds);
    return Promise.resolve({ ...this.decision(w, Number.MAX_SAFE_INTEGER, windowSeconds), limitUnknown: true });
  }

  reset(key: string): Promise<void> {
    this.windows.delete(key);
    return Promise.resolve();
  }
}

/**
 * Shared limiter across API instances: INCR + EXPIRE in one MULTI. FAIL-03: when Redis is unreachable the
 * limiter falls back to a per-instance memory limiter (limits still apply, per instance) instead of failing
 * every login and webhook with 500.
 */
export class RedisRateLimiter extends RateLimiter implements OnModuleDestroy {
  constructor(
    private readonly redis: Redis,
    private readonly prefix = 'rl:',
    private readonly fallback: RateLimiter = new MemoryRateLimiter({ now: () => Date.now() }),
  ) {
    super();
  }

  async hit(key: string, limit: number, windowSeconds: number): Promise<RateDecision> {
    try {
      return await this.redisHit(key, limit, windowSeconds);
    } catch {
      return this.fallback.hit(key, limit, windowSeconds);
    }
  }

  private async redisHit(key: string, limit: number, windowSeconds: number): Promise<RateDecision> {
    const k = this.prefix + key;
    const res = await this.redis.multi().incr(k).expire(k, windowSeconds, 'NX').ttl(k).exec();
    const count = Number(res?.[0]?.[1] ?? 0);
    const ttl = Number(res?.[2]?.[1] ?? windowSeconds);
    return { allowed: count <= limit, count, retryAfterSeconds: Math.max(1, ttl) };
  }

  async peek(key: string, windowSeconds: number): Promise<RateDecision & { limitUnknown: true }> {
    const k = this.prefix + key;
    try {
      const [count, ttl] = await Promise.all([this.redis.get(k), this.redis.ttl(k)]);
      return { allowed: true, count: Number(count ?? 0), retryAfterSeconds: ttl > 0 ? ttl : windowSeconds, limitUnknown: true };
    } catch {
      return this.fallback.peek(key, windowSeconds);
    }
  }

  async reset(key: string): Promise<void> {
    await this.redis.del(this.prefix + key).catch(() => undefined);
    await this.fallback.reset(key);
  }

  onModuleDestroy(): void {
    this.redis.disconnect();
  }
}
