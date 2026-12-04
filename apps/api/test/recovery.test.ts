import { Redis } from 'ioredis';
import { describe, expect, it } from 'vitest';
import { MemoryRateLimiter, RedisRateLimiter } from '../src/shared/infrastructure/rate-limiters';

describe('failure recovery without the database (10.3)', () => {
  it('FAIL-03 Redis down: the shared limiter answers from its per-instance fallback, fast, and still limits', async () => {
    // Port 1 refuses connections; no offline queue, so commands fail at once instead of hanging a login.
    const redis = new Redis('redis://127.0.0.1:1', { lazyConnect: true, maxRetriesPerRequest: 0, enableOfflineQueue: false, retryStrategy: () => null });
    let now = 1_000_000;
    const limiter = new RedisRateLimiter(redis, 'rl:test:', new MemoryRateLimiter({ now: () => now }));
    try {
      const started = Date.now();
      const first = await limiter.hit('login:1.2.3.4', 2, 60);
      expect(Date.now() - started).toBeLessThan(1000);
      expect(first.allowed).toBe(true);
      expect((await limiter.hit('login:1.2.3.4', 2, 60)).allowed).toBe(true);
      expect((await limiter.hit('login:1.2.3.4', 2, 60)).allowed).toBe(false); // the limit still applies
      now += 61_000;
      expect((await limiter.hit('login:1.2.3.4', 2, 60)).allowed).toBe(true);
      expect((await limiter.peek('login:1.2.3.4', 60)).count).toBe(1);
      await limiter.reset('login:1.2.3.4');
      expect((await limiter.peek('login:1.2.3.4', 60)).count).toBe(0);
    } finally {
      redis.disconnect();
    }
  });
});
