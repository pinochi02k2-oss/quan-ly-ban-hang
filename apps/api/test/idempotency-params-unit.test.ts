import { randomUUID } from 'node:crypto';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { pathToFileURL } from 'node:url';
import { Body, Controller, HttpCode, Param, Post, type INestApplication } from '@nestjs/common';
import { ROUTE_ARGS_METADATA } from '@nestjs/common/constants';
import { RouteParamtypes } from '@nestjs/common/enums/route-paramtypes.enum';
import { APP_INTERCEPTOR, Reflector } from '@nestjs/core';
import { Test } from '@nestjs/testing';
import type { NextFunction, Request, Response } from 'express';
import request from 'supertest';
import type { PoolClient } from 'pg';
import { afterAll, afterEach, beforeAll, beforeEach, describe, expect, it, vi } from 'vitest';
import type { AppConfig } from '../src/config';
import { AppError, conflict } from '../src/shared/application/errors';
import { Idempotency, IdempotencyStore, type BeginResult } from '../src/shared/application/idempotency';
import { isOutcomeUnknown, markOutcomeUnknown, type TransactionRunner, type Tx } from '../src/shared/application/transaction';
import { Db } from '../src/shared/infrastructure/db/db';
import { Auth } from '../src/shared/interface/decorators';
import { IDEMPOTENT, Idempotent, IdempotencyInterceptor } from '../src/shared/interface/idempotency.interceptor';

/**
 * The Idempotency-Key without a database: it belongs to the resource in the path (IDEM-08, IDEM-09), and it is free again only
 * when nothing was stored (IDEM-12). The real interceptor and service, behind real HTTP routing, use a store in memory that
 * follows PgIdempotencyStore. The routes stand in for the real ones with
 * the same paths; payments, refunds and dispatch are tested against PostgreSQL in payments.test.ts and dispatch.test.ts.
 */
class MemoryStore extends IdempotencyStore {
  readonly rows = new Map<string, { hash: string; status?: number; body?: unknown }>();
  private id = (p: { scope: string; key: string }) => `${p.scope} ${p.key}`;
  async begin(_tx: Tx, p: Parameters<IdempotencyStore['begin']>[1]): Promise<BeginResult> {
    const row = this.rows.get(this.id(p));
    if (!row) {
      this.rows.set(this.id(p), { hash: p.requestHash });
      return { kind: 'new' };
    }
    if (row.hash !== p.requestHash) return { kind: 'conflict' };
    return row.status === undefined ? { kind: 'in_progress' } : { kind: 'replay', status: row.status, body: row.body };
  }
  async complete(_tx: Tx, p: Parameters<IdempotencyStore['complete']>[1]): Promise<void> {
    Object.assign(this.rows.get(this.id(p))!, { status: p.status, body: p.body });
  }
  async release(_tx: Tx, p: { scope: string; key: string }): Promise<void> {
    this.rows.delete(this.id(p));
  }
}

const calls: string[] = [];
let failNext: Error | undefined;
const done = (id: string) => {
  if (failNext) {
    const err = failNext;
    failNext = undefined;
    throw err;
  }
  calls.push(id);
  return { id, n: calls.length };
};

@Controller()
class Routes {
  @Post('orders/:id/payments')
  @Idempotent()
  pay(@Param('id') id: string, @Body() _body: unknown) {
    return done(id);
  }
  @Post('payments/:id/refunds')
  @Idempotent()
  refund(@Param('id') id: string, @Body() _body: unknown) {
    return done(id);
  }
  /** No body at all, like the real route: only the path tells two calls apart. */
  @Post('export-versions/:id/dispatch/retry-failed')
  @HttpCode(202)
  @Idempotent()
  retry(@Param('id') id: string) {
    return done(id);
  }
  /** Two parameters: no real idempotent route has them today. */
  @Post('pairs/:a/:b')
  @Idempotent()
  pair(@Param('a') a: string, @Param('b') b: string) {
    return done(`${a}/${b}`);
  }
}

describe('the Idempotency-Key at the interceptor (no database)', () => {
  let app: INestApplication;
  const store = new MemoryStore();

  beforeAll(async () => {
    const tx = { inTenant: (_s: unknown, fn: (t: unknown) => unknown) => fn({}) } as unknown as TransactionRunner;
    const module = await Test.createTestingModule({
      controllers: [Routes],
      providers: [{ provide: APP_INTERCEPTOR, useFactory: () => new IdempotencyInterceptor(new Reflector(), new Idempotency(tx, store)) }],
    }).compile();
    app = module.createNestApplication({ logger: false });
    app.use((req: Request & { auth?: unknown }, _res: Response, next: NextFunction) => {
      req.auth = { tenantId: 't', userId: 'u' };
      next();
    });
    app.useGlobalFilters({
      catch(err: unknown, host: { switchToHttp(): { getResponse<T>(): T } }) {
        const res = host.switchToHttp().getResponse<Response>();
        if (err instanceof AppError) res.status(409).json({ code: err.code });
        else res.status(500).json({});
      },
    });
    await app.init();
  });
  afterAll(() => app?.close());
  beforeEach(() => {
    calls.length = 0;
    store.rows.clear();
  });
  afterEach(() => vi.restoreAllMocks());

  const post = (path: string, key: string, body?: object) => {
    const r = request(app.getHttpServer()).post(path).set('Idempotency-Key', key);
    return body ? r.send(body) : r;
  };

  it.each([
    ['payments', (id: string) => `/orders/${id}/payments`, { amount: '50000' }],
    ['refunds', (id: string) => `/payments/${id}/refunds`, { amount: '50000' }],
    ['retry of a dispatch', (id: string) => `/export-versions/${id}/dispatch/retry-failed`, undefined],
  ])('IDEM-08 %s: the same key and body on another resource is a conflict, never the first answer', async (_name, path, body) => {
    const [a, b, key] = [randomUUID(), randomUUID(), randomUUID()];
    const first = await post(path(a), key, body);
    expect(first.body).toEqual({ id: a, n: 1 });
    const other = await post(path(b), key, body);
    expect([other.status, other.body.code, other.headers['idempotent-replayed']]).toEqual([409, 'IDEMPOTENCY_CONFLICT', undefined]);
    expect(calls).toEqual([a]);
    // The refusal leaves the first key alone, and a new key serves the second resource.
    const replay = await post(path(a), key, body);
    expect([replay.status, replay.body, replay.headers['idempotent-replayed']]).toEqual([first.status, first.body, 'true']);
    expect((await post(path(b), randomUUID(), body)).body.id).toBe(b);
    expect(calls).toEqual([a, b]);
  });

  it('IDEM-09 every path parameter counts, by name; the scope stays the route pattern', async () => {
    const key = randomUUID();
    expect((await post('/pairs/x/y', key, {})).body.id).toBe('x/y');
    for (const p of ['/pairs/y/x', '/pairs/x/z', '/pairs/z/y']) expect((await post(p, key, {})).body.code, p).toBe('IDEMPOTENCY_CONFLICT');
    expect((await post('/pairs/x/y', key, {})).headers['idempotent-replayed']).toBe('true');
    expect([...store.rows.keys()]).toEqual([`POST /pairs/:a/:b ${key}`]);
  });

  it('IDEM-09 a failed request releases the key, which may then serve another resource', async () => {
    const [a, b, key] = [randomUUID(), randomUUID(), randomUUID()];
    failNext = new Error('simulated failure');
    expect((await post(`/orders/${a}/payments`, key, {})).status).toBe(500);
    expect((await post(`/orders/${b}/payments`, key, {})).body.id).toBe(b);
  });

  describe('IDEM-12 the key is free again only when nothing was stored', () => {
    const lost = () => new Error('Connection terminated unexpectedly');

    it('the answer cannot be kept: the caller gets it all the same, and a repeat does not run the operation again', async () => {
      const [id, key] = [randomUUID(), randomUUID()];
      vi.spyOn(store, 'complete').mockRejectedValueOnce(lost());
      const first = await post(`/orders/${id}/payments`, key, {});
      expect([first.status, first.body]).toEqual([201, { id, n: 1 }]);
      const repeat = await post(`/orders/${id}/payments`, key, {});
      expect([repeat.status, repeat.body.code]).toEqual([409, 'IDEMPOTENCY_IN_PROGRESS']);
      expect(calls).toEqual([id]);
    });

    it('nobody can tell whether the operation was stored: a repeat is refused', async () => {
      const [id, key] = [randomUUID(), randomUUID()];
      failNext = lost();
      markOutcomeUnknown(failNext);
      expect((await post(`/orders/${id}/payments`, key, {})).status).toBe(500);
      const repeat = await post(`/orders/${id}/payments`, key, {});
      expect([repeat.status, repeat.body.code]).toEqual([409, 'IDEMPOTENCY_IN_PROGRESS']);
      expect(calls).toEqual([]);
    });

    it('the key cannot be freed: the caller still learns why the operation was refused', async () => {
      failNext = conflict('ORDER_CANCELLED');
      vi.spyOn(store, 'release').mockRejectedValueOnce(lost());
      const r = await post(`/orders/${randomUUID()}/payments`, randomUUID(), {});
      expect([r.status, r.body.code]).toEqual([409, 'ORDER_CANCELLED']);
    });

    it.each([
      ['the connection dies during COMMIT: nobody can tell whether it was stored', { COMMIT: lost(), ROLLBACK: lost() }, true],
      ['the server refuses the COMMIT: nothing was stored', { COMMIT: new Error('deferred constraint') }, false],
      ['the connection dies before COMMIT: nothing was stored', { WORK: lost(), ROLLBACK: lost() }, false],
    ] as [string, Record<string, Error>, boolean][])('%s', async (_name, fails, unknown) => {
      const db = new Db({ DATABASE_URL: 'postgres://nobody@127.0.0.1:1/none' } as AppConfig);
      const query = (sql: string) => (fails[sql] ? Promise.reject(fails[sql]) : Promise.resolve({ rows: [], rowCount: 0 }));
      const client = { on: () => undefined, removeListener: () => undefined, release: () => undefined, query } as unknown as PoolClient;
      db.pool.connect = (() => Promise.resolve(client)) as unknown as typeof db.pool.connect;
      const err = await db.withoutTenant(() => query('WORK')).then(() => undefined, (e: unknown) => e);
      expect(err).toBe(fails.COMMIT ?? fails.WORK);
      expect(isOutcomeUnknown(err)).toBe(unknown);
      await db.onModuleDestroy();
    });
  });

  it('IDEM-10 no idempotent route reads the query string, another header or the raw request, which the key does not cover', async () => {
    const src = resolve(__dirname, '../src');
    const files = readdirSync(src, { recursive: true, encoding: 'utf8' }).filter((f) => f.endsWith('.ts'));
    const marked = files.map((f) => [f, (readFileSync(join(src, f), 'utf8').match(/^\s*@Idempotent\(\)/gm) ?? []).length] as const).filter(([, n]) => n > 0);

    type Arg = { factory?: unknown; data?: unknown };
    const argsOf = (c: object, name: string) => Object.entries((Reflect.getMetadata(ROUTE_ARGS_METADATA, c, name) ?? {}) as Record<string, Arg>);
    class Probe {
      get(@Auth() _auth: unknown) {}
    }
    const authFactory = argsOf(Probe, 'get')[0]![1].factory;
    expect(authFactory).toBeTypeOf('function');
    const allowed = ([key, arg]: [string, Arg]) => {
      if (arg.factory) return arg.factory === authFactory; // a custom decorator may read anything
      const type = Number(key.split(':')[0]);
      if (type === RouteParamtypes.HEADERS) return ['user-agent', 'idempotency-key'].includes(String(arg.data)); // audit data, not input
      return [RouteParamtypes.PARAM, RouteParamtypes.BODY, RouteParamtypes.IP, RouteParamtypes.RESPONSE].includes(type);
    };

    const found: string[] = [];
    const uncovered: string[] = [];
    for (const [f] of marked) {
      const exported = Object.values((await import(/* @vite-ignore */ pathToFileURL(join(src, f)).href)) as Record<string, unknown>);
      for (const c of exported.filter((x): x is { name: string; prototype: Record<string, unknown> } => typeof x === 'function' && !!x.prototype)) {
        for (const name of Object.getOwnPropertyNames(c.prototype)) {
          const handler = c.prototype[name];
          if (typeof handler !== 'function' || !Reflect.getMetadata(IDEMPOTENT, handler)) continue;
          found.push(`${c.name}.${name}`);
          if (!argsOf(c, name).every(allowed)) uncovered.push(`${c.name}.${name}`);
        }
      }
    }
    // Every use of the decorator in the source was inspected.
    expect(found).toHaveLength(marked.reduce((n, [, k]) => n + k, 0));
    expect(found).toEqual(expect.arrayContaining(['PaymentsController.record', 'PaymentsController.refund', 'DispatchController.start']));
    expect(uncovered).toEqual([]);
  });
});
