import 'reflect-metadata';
import { randomBytes } from 'node:crypto';
import { Writable } from 'node:stream';
import { Controller, HttpCode, Post, type INestApplication } from '@nestjs/common';
import { APP_GUARD } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import request from 'supertest';
import { afterEach, describe, expect, it } from 'vitest';
import { configureApp } from '../src/bootstrap';
import { APP_CONFIG } from '../src/config';
import { WebhooksController } from '../src/modules/integrations/interface/http/integrations.controller';
import { RateLimiter } from '../src/shared/application/rate-limiter';
import { networkOf } from '../src/shared/domain/network-address';
import { loggingModule } from '../src/shared/infrastructure/observability/logging';
import { MemoryRateLimiter } from '../src/shared/infrastructure/rate-limiters';
import { RATE_LIMIT, RateLimit, RateLimitGuard } from '../src/shared/interface/rate-limit.guard';
import { VisitorAddress } from '../src/shared/interface/visitor-address';

/** The limits by address, through the real bootstrap, guard and logger, with no database (STEP_13I_PLAN §3). */
@Controller('probe')
class ProbeController {
  @Post('limited')
  @HttpCode(200)
  @RateLimit(3, 60)
  limited() {
    return { ok: true };
  }
}

const SECRET = randomBytes(32).toString('base64');
const ANN = '198.51.100.7';
const BOB = '203.0.113.9';

let app: INestApplication | undefined;
let log = '';
/** The names of the counters that were hit, in order. */
let counters: string[] = [];

class RecordingLimiter extends MemoryRateLimiter {
  override hit(key: string, limit: number, windowSeconds: number) {
    counters.push(key);
    return super.hit(key, limit, windowSeconds);
  }
}

async function start(secret: string | undefined) {
  log = '';
  counters = [];
  const destination = new Writable({
    write(chunk: Buffer, _enc, cb) {
      log += chunk.toString('utf8');
      cb();
    },
  });
  const m = await Test.createTestingModule({
    imports: [loggingModule({ level: 'trace', destination })],
    controllers: [ProbeController],
    providers: [
      { provide: APP_CONFIG, useValue: { WEB_API_SECRET: secret } },
      { provide: RateLimiter, useValue: new RecordingLimiter({ now: () => Date.now() }) },
      VisitorAddress,
      { provide: APP_GUARD, useClass: RateLimitGuard },
    ],
  }).compile();
  app = configureApp(m.createNestApplication({ bufferLogs: false }));
  await app.init();
}

const send = async (headers: Record<string, string> = {}) =>
  (
    await request(app!.getHttpServer() as Parameters<typeof request>[0])
      .post('/api/v1/probe/limited')
      .set(headers)
  ).status;
const from = (visitor: string, proof = SECRET) => ({ 'X-LSC-Visitor': visitor, 'X-LSC-Web-Proof': proof });
const times = async (n: number, headers: (i: number) => Record<string, string>) => {
  const all: number[] = [];
  for (let i = 0; i < n; i++) all.push(await send(headers(i)));
  return all;
};

afterEach(async () => {
  await app?.close();
  app = undefined;
});

describe('limits by address count visitors (RATE-05, RATE-06)', () => {
  it('RATE-05 two visitors have two limits', async () => {
    await start(SECRET);
    expect(await times(4, () => from(ANN))).toEqual([200, 200, 200, 429]);
    expect(await send(from(BOB))).toBe(200);
    expect(await send(from(ANN))).toBe(429);
  });

  it('RATE-05 one IPv6 household has one limit, its neighbour another; an IPv4 address is one visitor in both spellings', async () => {
    await start(SECRET);
    expect(await times(4, (i) => from(`2001:db8:1:2:${i}::${i + 1}`))).toEqual([200, 200, 200, 429]);
    expect(await send(from('2001:db8:1:3::1'))).toBe(200);
    expect(await times(4, (i) => from(i % 2 ? ANN : `::ffff:${ANN}`))).toEqual([200, 200, 200, 429]);
  });

  it.each([
    ['no proof', SECRET, (i: number): Record<string, string> => ({ 'X-LSC-Visitor': `198.51.100.${i}` })],
    ['a wrong proof', SECRET, (i: number) => from(`198.51.100.${i}`, randomBytes(32).toString('base64'))],
    ['an empty proof', SECRET, (i: number) => from(`198.51.100.${i}`, '')],
    ['a proof, but the API has no secret', undefined, (i: number) => from(`198.51.100.${i}`)],
    ['no secret and an empty proof', undefined, (i: number) => from(`198.51.100.${i}`, '')],
    ['the proof with something that is no address', SECRET, (i: number) => from(['', 'unknown', '1.2.3', `${ANN}, ${BOB}`][i % 4]!)],
    ['the proof alone', SECRET, () => ({ 'X-LSC-Web-Proof': SECRET })],
    ['an invented X-Forwarded-For', SECRET, (i: number) => ({ 'X-Forwarded-For': `198.51.100.${i}` })],
  ])('RATE-06 %s: counted as before, together with everybody else', async (_name, secret, headers) => {
    await start(secret);
    expect(await send()).toBe(200);
    expect(await times(3, headers)).toEqual([200, 200, 429]);
    expect(await send()).toBe(429);
    expect(new Set(counters).size).toBe(1);
    expect(counters[0]).toMatch(/^route:ProbeController\.limited:(::ffff:)?127\.0\.0\.1$/);
  });

  it('RATE-06 a visitor can never have the counter of a connection', async () => {
    await start(SECRET);
    expect(await times(4, () => from('127.0.0.1'))).toEqual([200, 200, 200, 429]);
    expect(await send()).toBe(200);
  });

  it('RATE-06 the webhook route keeps its 12,000 calls a minute', () => {
    const handler = Object.getOwnPropertyDescriptor(WebhooksController.prototype, 'receive')!.value as object;
    expect(Reflect.getMetadata(RATE_LIMIT, handler)).toEqual({ limit: 12_000, windowSeconds: 60 });
  });
});

describe('addresses and the proof stay out of the log (LOG-03)', () => {
  it('LOG-03 no line holds the proof, the visitor or X-Forwarded-For; a wrong proof is reported once', async () => {
    await start(SECRET);
    const wrong = randomBytes(32).toString('base64');
    await times(4, () => ({ ...from(ANN), 'X-Forwarded-For': `${BOB}, 10.0.0.1` }));
    expect(log).not.toContain('proof');
    await times(3, () => ({ ...from(ANN, wrong), 'X-Forwarded-For': BOB }));
    expect(log.split('\n').filter((l) => l.includes('"req"')).length).toBeGreaterThan(0);
    for (const secret of [SECRET, wrong, ANN, BOB, '10.0.0.1']) expect.soft(log).not.toContain(secret);
    expect(log.split('\n').filter((l) => l.includes('proof of the web'))).toHaveLength(1);
  });
});

describe('what counts as one visitor', () => {
  it.each([
    [ANN, ANN],
    [`::ffff:${ANN}`, ANN],
    ['::FFFF:c633:6407', ANN],
    ['2001:db8:1:2:3:4:5:6', '2001:db8:1:2::/64'],
    ['2001:DB8:1:2::', '2001:db8:1:2::/64'],
    ['2001:db8::1', '2001:db8:0:0::/64'],
    ['::1', '0:0:0:0::/64'],
    ['fe80::1%eth0', null],
    [`${ANN}:443`, null],
    ['[2001:db8::1]', null],
    [' 198.51.100.7', null],
    ['198.51.100.007', null],
    ['', null],
    ['unknown', null],
  ])('%s is %s', (address, network) => {
    expect(networkOf(address)).toBe(network);
  });
});

describe('the limiter in memory (RATE-08)', () => {
  it('RATE-08 forgets a counter after its window, and keeps the count of a running one', async () => {
    let now = 1_000_000;
    const limiter = new MemoryRateLimiter({ now: () => now });
    for (let i = 0; i < 500; i++) await limiter.hit(`short:${i}`, 1, 60);
    for (let i = 0; i < 3; i++) await limiter.hit('long', 50, 900);
    expect(limiter.size).toBe(501);
    now += 121_000;
    expect((await limiter.hit('long', 50, 900)).count).toBe(4);
    expect(limiter.size).toBe(1);
  });
});
