import { randomBytes, randomUUID } from 'node:crypto';
import type pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { z } from 'zod';
import { AuditLog } from '../src/modules/audit/application/audit-log.port';
import { StepUpVerifier, type StepUpProof } from '../src/modules/identity/application/use-cases/step-up';
import { addMember, createUser } from '../src/modules/tenancy/infrastructure/provisioning';
import type { Tx } from '../src/shared/application/transaction';
import type { AuthContext } from '../src/shared/domain/auth-context';
import type { Permission } from '../src/shared/domain/permissions';
import { queryOne } from '../src/shared/infrastructure/db/sql';
import { totp } from '../src/shared/infrastructure/security/totp';
import { sampleOverlap, waitAnyLockWait } from './support/concurrency';
import { adminPool, bearer, createHarness, login, type Harness } from './support/harness';
import { lockProbe } from './support/locks';
import { createWorld, type TestUser, type World } from './support/world';

/**
 * Phase 11 step 11.B.3 (ADR-016 §3.4 O-18, O-22, O-23; migration 0043): the step-up TOTP infrastructure.
 * No protected action exists yet (R-13), so the second request is a test-only action: `StepUpVerifier.run` with a
 * mutation that writes one audit record, in the same transaction (founder decision 11.B.3 Q1).
 * STP-02, STP-03, STP-04, STP-06, STP-07, STP-09. STP-01, STP-05 and STP-08 need the real actions (Q3).
 */
const ACTION = 'carrier_outcome_resolve';
const TARGET_TYPE = 'carrier_result';
const WINDOW = 16 * 60_000; // past the 15-minute windows of every limit

describe('step-up TOTP (11.B.3: STP-02, 03, 04, 06, 07, 09)', () => {
  let admin: pg.Pool;
  let h: Harness;
  let world: World;
  let resolver: TestUser;
  let resolverToken: string;
  let ownerToken: string;
  let auth: AuthContext;

  beforeAll(async () => {
    admin = adminPool();
    world = await createWorld(admin, 'stp');
    h = await createHarness();
    const sfx = randomBytes(3).toString('hex');
    const password = `Pw-${randomBytes(9).toString('base64url')}`;
    const id = await createUser(admin, { email: `resolver.${sfx}@example.test`, displayName: `resolver ${sfx}`, password });
    resolver = { id, email: `resolver.${sfx}@example.test`, password, membershipId: await addMember(admin, { tenantId: world.a.id, userId: id, roleCodes: ['shop_manager', 'order_staff'] }) }; // order_staff: may record a payment (LOR-09)
    ownerToken = (await login(h, world.a.owner, world.a.slug)).accessToken;
    const g = await h.http().post(`/members/${resolver.membershipId}/dedicated-roles/grant`).set(bearer(ownerToken)).send({ role: 'carrier_outcome_resolver', reason: 'thử step-up' });
    expect(g.status, JSON.stringify(g.body)).toBe(200);
    resolverToken = (await login(h, resolver, world.a.slug)).accessToken; // enrols TOTP (shop_manager is privileged)
    auth = {
      userId: resolver.id,
      tenantId: world.a.id,
      membershipId: resolver.membershipId,
      scope: 'full',
      permissions: new Set<Permission>(['carrier.reconciliation.resolve']),
      totpEnabled: true,
      actor: { kind: 'user' },
    };
  });
  afterAll(async () => {
    await h?.close();
    await admin?.end();
  });

  /** A fresh 30-second step, and past every 15-minute window, so each test starts clean. */
  const freshWindow = () => h.clock.advance(WINDOW);
  const nextStep = () => h.clock.advance(30_000);
  const code = (u: TestUser = resolver) => totp(u.totpSecret!, h.clock.now());
  const challenge = (targetId: string, token = resolverToken, action = ACTION, targetType = TARGET_TYPE) =>
    h.http().post('/step-up/challenges').set(bearer(token)).send({ action, targetType, targetId });
  const newChallenge = async (targetId = randomUUID()) => {
    const r = await challenge(targetId);
    expect(r.status, JSON.stringify(r.body)).toBe(201);
    return { id: r.body.challengeId as string, targetId };
  };
  /** The test-only protected action: one audit record carrying the step-up proof, written after the step-up. */
  const act = (c: { id: string; targetId: string }, totpCode: string, who: AuthContext = auth, fail = false, hold?: { entered: () => void; gate: Promise<void> }) =>
    h.app.get(StepUpVerifier).run(who, { action: ACTION, targetType: TARGET_TYPE, targetId: c.targetId, challengeId: c.id, code: totpCode }, async (t, proof: StepUpProof) => {
      await h.app.get(AuditLog).record(t, { tenantId: who.tenantId, actorUserId: who.userId, action: 'test.step_up_protected', entityType: 'carrier_result', entityId: c.targetId, data: { stepUp: proof } });
      if (hold) {
        hold.entered();
        await hold.gate;
      }
      if (fail) throw new Error('the protected mutation failed');
      return proof;
    });
  const refused = { code: 'STEP_UP_REQUIRED' };
  const failures = async () => (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM step_up_failed_verifications WHERE actor_user_id = $1', [resolver.id])).rows[0]!.n;
  const lastStep = async () => (await admin.query<{ s: string | null }>('SELECT totp_last_used_step::text AS s FROM users WHERE id = $1', [resolver.id])).rows[0]!.s;

  it('the challenge route: known action and target type, the permission, TOTP; an operator-free, tenant-bound row', async () => {
    freshWindow();
    expect((await challenge(randomUUID(), resolverToken, 'no_such_action')).body.code).toBe('UNKNOWN_STEP_UP_ACTION');
    expect((await challenge(randomUUID(), resolverToken, ACTION, 'shipment')).body.code).toBe('STEP_UP_TARGET_TYPE');
    expect((await challenge(randomUUID(), ownerToken)).status).toBe(403); // the owner holds no carrier.reconciliation.resolve
    const target = randomUUID();
    const first = await challenge(target);
    expect(first.status).toBe(201);
    expect(first.body).toMatchObject({ action: ACTION, targetType: TARGET_TYPE, targetId: target, reused: false });
    const again = await challenge(target);
    expect(again.body).toMatchObject({ challengeId: first.body.challengeId, reused: true }); // same binding, unexpired
    const row = (await admin.query('SELECT tenant_id, actor_user_id, step_up_policy_id, policy_version, permission, attempt_count, consumed_at FROM step_up_challenges WHERE id = $1', [first.body.challengeId])).rows[0];
    expect(row).toMatchObject({ tenant_id: world.a.id, actor_user_id: resolver.id, step_up_policy_id: ACTION, policy_version: 'SU-1', permission: 'carrier.reconciliation.resolve', attempt_count: 0, consumed_at: null });
  });

  it('STP-02 the code is checked against the actor’s own secret, in the action’s transaction; another binding is refused; the proof carries the step', async () => {
    freshWindow();
    nextStep();
    const c = await newChallenge();
    await expect(act(c, code(world.a.owner))).rejects.toMatchObject(refused); // the owner's code, the resolver's challenge
    await expect(act({ id: c.id, targetId: randomUUID() }, code())).rejects.toMatchObject(refused); // another target
    const ownerAuth: AuthContext = { ...auth, userId: world.a.owner.id, membershipId: world.a.owner.membershipId };
    await expect(act(c, code(world.a.owner), ownerAuth)).rejects.toMatchObject(refused); // another actor
    await expect(act({ id: randomUUID(), targetId: c.targetId }, code())).rejects.toMatchObject(refused); // no challenge
    const proof = await act(c, code());
    expect(proof).toEqual({ method: 'totp', step: Math.floor(h.clock.now() / 30_000) });
    expect((await admin.query('SELECT consumed_at FROM step_up_challenges WHERE id = $1', [c.id])).rows[0].consumed_at).not.toBeNull();
    // Used once: the same challenge (and the same step on another challenge) is refused.
    await expect(act(c, code())).rejects.toMatchObject(refused);
    const other = await newChallenge();
    await expect(act(other, code())).rejects.toMatchObject(refused); // step already used
    const audit = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action = 'test.step_up_protected' AND entity_id = $2", [world.a.id, c.targetId])).rows;
    expect(audit).toEqual([{ data: { stepUp: { method: 'totp', step: proof.step } } }]);
  });

  it('a rolled-back action also rolls back the consumption of the step and of the challenge: the same code works again', async () => {
    freshWindow();
    nextStep();
    const c = await newChallenge();
    const before = await lastStep();
    await expect(act(c, code(), auth, true)).rejects.toThrow('the protected mutation failed');
    expect(await lastStep()).toBe(before);
    expect((await admin.query('SELECT consumed_at, attempt_count FROM step_up_challenges WHERE id = $1', [c.id])).rows[0]).toEqual({ consumed_at: null, attempt_count: 0 });
    expect((await act(c, code())).method).toBe('totp');
  });

  it('STP-03 / STP-09 / LOR-04 at most 5 attempts per challenge and 5 failed step-ups per actor in 15 minutes, counted from the failure records; failures are committed with their audit; the table is append-only', async () => {
    freshWindow();
    nextStep();
    const c = await newChallenge();
    const f0 = await failures();
    for (let n = 0; n < 5; n++) await expect(act(c, '000000')).rejects.toMatchObject(refused);
    expect(await failures()).toBe(f0 + 5); // committed although refused (commit, then refuse)
    const audited = (await admin.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'auth.step_up.verification_failed' AND entity_id = $2", [world.a.id, c.id])).rows[0].n;
    expect(audited).toBe(5);
    const before = await lastStep();
    await expect(act(c, code())).rejects.toMatchObject(refused); // attempts exhausted: the right code is not even checked
    expect([await failures(), await lastStep()]).toEqual([f0 + 5, before]);
    // Five failures in the window: a new challenge is refused too, with the right code.
    const d = await newChallenge();
    await expect(act(d, code())).rejects.toMatchObject(refused);
    expect(await lastStep()).toBe(before);
    // A success leaves no failure row; after the window the actor may step up again.
    freshWindow();
    nextStep();
    const e = await newChallenge();
    await act(e, code());
    expect(await failures()).toBe(f0 + 5);
    // Append-only, for the owner too.
    await expect(admin.query('UPDATE step_up_failed_verifications SET reason_code = reason_code WHERE actor_user_id = $1', [resolver.id])).rejects.toBeDefined();
    await expect(admin.query('DELETE FROM step_up_failed_verifications WHERE actor_user_id = $1', [resolver.id])).rejects.toBeDefined();
    // Failures only: no row has any other reason (STEP_ALREADY_USED comes from STP-02's used step).
    const reasons = (await admin.query('SELECT DISTINCT reason_code FROM step_up_failed_verifications WHERE actor_user_id = $1 ORDER BY 1', [resolver.id])).rows.map((r) => r.reason_code);
    expect(reasons.every((r) => ['STEP_ALREADY_USED', 'WRONG_CODE'].includes(r))).toBe(true);
  });

  it('STP-03 at most 3 new challenges per action in 15 minutes; a reused challenge does not count; the first refusal of the window is audited once', async () => {
    freshWindow();
    for (let n = 0; n < 3; n++) await newChallenge();
    const reuse = await challenge((await newChallengeTargetOfLatest())!);
    expect(reuse.body.reused).toBe(true);
    const q = (await admin.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'auth.step_up.quota_exceeded' AND actor_user_id = $2", [world.a.id, resolver.id])).rows[0].n;
    for (let n = 0; n < 3; n++) {
      const r = await challenge(randomUUID());
      expect([r.status, r.body.code]).toEqual([429, 'STEP_UP_QUOTA_EXCEEDED']);
    }
    expect((await admin.query("SELECT count(*)::int AS n FROM audit_logs WHERE tenant_id = $1 AND action = 'auth.step_up.quota_exceeded' AND actor_user_id = $2", [world.a.id, resolver.id])).rows[0].n).toBe(q + 1);
    freshWindow();
    expect((await challenge(randomUUID())).status).toBe(201);
  });
  const newChallengeTargetOfLatest = async () =>
    (await admin.query<{ t: string }>('SELECT target_id AS t FROM step_up_challenges WHERE actor_user_id = $1 ORDER BY issued_at DESC LIMIT 1', [resolver.id])).rows[0]?.t;

  it('STP-04 neither the code nor the secret appears in the audit records, the outbox or the step-up tables', async () => {
    freshWindow();
    nextStep();
    const c = await newChallenge();
    const wrong = '135792';
    await expect(act(c, wrong)).rejects.toMatchObject(refused);
    const right = code();
    await act(c, right);
    const values = (o: unknown): string[] => (o && typeof o === 'object' ? Object.entries(o).flatMap(([k, v]) => [k, ...values(v)]) : [String(o)]);
    const audit = (await admin.query("SELECT data FROM audit_logs WHERE tenant_id = $1 AND action LIKE 'auth.step_up.%'", [world.a.id])).rows.flatMap((r) => values(r.data));
    const outbox = (await admin.query('SELECT payload FROM outbox_events WHERE tenant_id = $1', [world.a.id])).rows.flatMap((r) => values(r.payload));
    const rows = (await admin.query('SELECT row_to_json(f) AS j FROM step_up_failed_verifications f WHERE actor_user_id = $1', [resolver.id])).rows.flatMap((r) => values(r.j));
    for (const secretish of [wrong, right, 'code', 'totpCode', 'secret']) {
      expect(audit, secretish).not.toContain(secretish);
      expect(outbox, secretish).not.toContain(secretish);
      expect(rows, secretish).not.toContain(secretish);
    }
  });

  it('STP-06 one code, two purposes: a code used to log in is refused for a step-up in the same step, and the reverse', async () => {
    freshWindow();
    nextStep();
    const viaLogin = await h.http().post('/auth/login').send({ email: resolver.email, password: resolver.password, tenant: world.a.slug });
    const loginCode = code();
    const mfa = await h.http().post('/auth/login/mfa').send({ mfaToken: viaLogin.body.mfaToken, code: loginCode });
    expect(mfa.status).toBe(200);
    const c = await newChallenge();
    await expect(act(c, loginCode)).rejects.toMatchObject(refused);
    nextStep();
    const used = code();
    await act(c, used);
    const again = await h.http().post('/auth/login').send({ email: resolver.email, password: resolver.password, tenant: world.a.slug });
    expect((await h.http().post('/auth/login/mfa').send({ mfaToken: again.body.mfaToken, code: used })).status).toBe(401);
    // An older step is refused once a newer one was used.
    const older = totp(resolver.totpSecret!, h.clock.now() - 30_000);
    const d = await newChallenge();
    await expect(act(d, older)).rejects.toMatchObject(refused);
  });

  /** The password step of a login, so that the MFA step can be sent at a chosen moment. */
  const loginStart = async () => {
    const r = await h.http().post('/auth/login').send({ email: resolver.email, password: resolver.password, tenant: world.a.slug });
    expect(r.status, JSON.stringify(r.body)).toBe(200);
    return r.body.mfaToken as string;
  };
  const loginMfa = (mfaToken: string, k: string) => h.http().post('/auth/login/mfa').send({ mfaToken, code: k }).then((r) => r.status);  /** How a step-up ended: 'ok', 'refused' (401 STEP_UP_REQUIRED), or the unexpected error itself. */
  const settled = (p: Promise<unknown>) => p.then(() => 'ok' as const, (e: unknown) => (typeof e === 'object' && e !== null && (e as { code?: string }).code === 'STEP_UP_REQUIRED' ? ('refused' as const) : (e as Error)));
  /** How a login MFA step ended: 'ok' (200), 'refused' (401), or the unexpected status. */
  const loginOutcome = (status: number) => (status === 200 ? ('ok' as const) : status === 401 ? ('refused' as const) : status);

  it('STP-07 the same challenge twice at once, two challenges with one code, and a login with a step-up on one code, 50 runs each: one success and one exact refusal per run, never both; overlap sampled', async () => {
    const series = async (name: string, once: () => Promise<unknown[]>) => {
      let overlapped = 0;
      let waitedRuns = 0;
      for (let n = 0; n < 50; n++) {
        freshWindow();
        nextStep();
        const sampled = await sampleOverlap(admin, once);
        // Exactly one success, and the loser refused for the expected reason (401 / STEP_UP_REQUIRED): not a 429, a 500 or a deadlock.
        expect([...sampled.value].map(String).sort(), `${name}, run ${n + 1}`).toEqual(['ok', 'refused']);
        if (sampled.overlapped) overlapped++;
        if (sampled.waited) waitedRuns++;
      }
      console.log(`STP-07 ${name}: 50 runs; sampled: two open transactions at the same instant in ${overlapped} runs, a lock wait seen in ${waitedRuns} runs`);
      // A lock wait needs two transactions in conflict, so a series with none is not valid.
      expect(waitedRuns, `${name}: no run of the series was seen waiting on a lock`).toBeGreaterThan(0);
    };
    await series('step-up x step-up, one challenge', async () => {
      const c = await newChallenge();
      const k = code();
      return Promise.all([settled(act(c, k)), settled(act(c, k))]);
    });
    await series('step-up x step-up, two challenges', async () => {
      const a = await newChallenge();
      const b = await newChallenge();
      const k = code();
      return Promise.all([settled(act(a, k)), settled(act(b, k))]);
    });
    await series('login x step-up', async () => {
      const token = await loginStart();
      const c = await newChallenge();
      const k = code();
      return Promise.all([loginMfa(token, k).then(loginOutcome), settled(act(c, k))]);
    });
  }, 300_000);

  it('STP-07 forced cases: step-up before step-up, login before step-up, step-up before login; the first rolls back (the second waits, then succeeds) or commits (the second waits, then is refused)', async () => {
    const cases: [first: 'step-up' | 'login', second: 'step-up' | 'login'][] = [
      ['step-up', 'step-up'],
      ['login', 'step-up'],
      ['step-up', 'login'],
    ];
    for (const [first, second] of cases) {
      for (const finish of ['rollback', 'commit'] as const) {
        const label = `${first} before ${second}, first ${finish}`;
        freshWindow();
        nextStep();
        const c1 = await newChallenge();
        const c2 = await newChallenge();
        const mfaToken = second === 'login' ? await loginStart() : '';
        const k = code();
        let entered!: () => void;
        const inside = new Promise<void>((resolve) => (entered = resolve));
        let release!: () => void;
        const gate = new Promise<void>((resolve) => (release = resolve));
        const raw = first === 'login' ? await admin.connect() : null;
        let firstDone: Promise<unknown> = Promise.resolve();
        try {
          if (first === 'step-up') {
            firstDone = settled(act(c1, k, auth, finish === 'rollback', { entered, gate }));
            await inside; // the step is consumed in an open transaction
          } else {
            // A login in flight: the same single UPDATE that consumes the step, in a transaction we hold open.
            await raw!.query('BEGIN');
            await raw!.query('UPDATE users SET totp_last_used_step = $2 WHERE id = $1 AND (totp_last_used_step IS NULL OR totp_last_used_step < $2)', [resolver.id, Math.floor(h.clock.now() / 30_000)]);
          }
          const secondDone = second === 'step-up' ? settled(act(c2, k)) : loginMfa(mfaToken, k).then(loginOutcome);
          await waitAnyLockWait(admin); // the second is blocked by the first
          if (first === 'step-up') release();
          else await raw!.query(finish === 'rollback' ? 'ROLLBACK' : 'COMMIT');
          const firstResult = await firstDone;
          // The first ended as asked: committed, or rolled back by the failing mutation (not refused, not another error).
          if (first === 'step-up') {
            if (finish === 'commit') expect(firstResult, label).toBe('ok');
            else expect(firstResult, label).toMatchObject({ message: 'the protected mutation failed' });
          }
          // The second waited, then: succeeded after a rollback, refused after a commit.
          expect(await secondDone, label).toBe(finish === 'rollback' ? 'ok' : 'refused');
        } finally {
          release();
          if (raw) {
            await raw.query('ROLLBACK').catch(() => {});
            raw.release();
          }
        }
      }
    }
  }, 120_000);

  it('LOR-09 while a step-up is open, the same person can record a payment; their second step-up waits for the first (LO-2)', async () => {
    freshWindow();
    nextStep();
    const post = (path: string, body: object) => h.http().post(path).set(bearer(resolverToken)).set('Idempotency-Key', randomUUID()).send(body);
    const customer = (await post('/customers', { displayName: 'Chị Mai' })).body as { id: string };
    const order = (await post('/orders', { customerId: customer.id, items: [] })).body as { id: string };
    const [first, second] = [await newChallenge(), await newChallenge()];
    const later = totp(resolver.totpSecret!, h.clock.now() + 30_000);
    // The action holds its transaction open before it has written an audit entry: only the person's row can stop the others.
    const stepUp = (c: { id: string; targetId: string }, totpCode: string, work: (t: Tx) => Promise<unknown>) =>
      settled(h.app.get(StepUpVerifier).run(auth, { action: ACTION, targetType: TARGET_TYPE, targetId: c.targetId, challengeId: c.id, code: totpCode }, work));
    let release!: () => void;
    const gate = new Promise<void>((resolve) => (release = resolve));
    let firstDone!: Promise<unknown>;
    const holder = await new Promise<number>((resolve) => {
      firstDone = stepUp(first, code(), async (t) => {
        resolve((await queryOne(t, z.object({ pid: z.number() }), 'SELECT pg_backend_pid() AS pid'))!.pid);
        await gate;
      });
    });
    const { waitsFor } = lockProbe(admin);
    try {
      const paid = post(`/orders/${order.id}/payments`, { amount: '100000', method: 'BANK_TRANSFER', purpose: 'DEPOSIT', occurredAt: new Date().toISOString() });
      expect(await Promise.race([paid.then((r) => r.status), waitsFor(holder).then(() => 'waits for the step-up')])).toBe(201);
      const secondDone = stepUp(second, later, () => Promise.resolve());
      await waitsFor(holder);
      release();
      expect([await firstDone, await secondDone]).toEqual(['ok', 'ok']);
    } finally {
      release();
    }
  });

  it('STP-03 / LOR-09 requests that come at the same moment do not get past the limits: each waits for the one before', async () => {
    /** Starts them all while nobody can write an audit entry, so none has committed when the last one begins; then lets them go. */
    const atOnce = async <T>(runs: (() => PromiseLike<T>)[]): Promise<T[]> => {
      const s = await admin.connect();
      try {
        await s.query('BEGIN');
        await s.query("SELECT pg_advisory_xact_lock(hashtextextended('audit:' || $1::text, 0))", [world.a.id]);
        const all = Promise.all(runs.map((run) => run()));
        const waiting = async () => (await admin.query("SELECT 1 FROM pg_stat_activity WHERE datname = current_database() AND wait_event_type = 'Lock'")).rowCount;
        await expect.poll(waiting, { timeout: 15_000 }).toBe(runs.length);
        await s.query('COMMIT');
        return await all;
      } finally {
        await s.query('ROLLBACK').catch(() => undefined);
        s.release();
      }
    };
    freshWindow();
    nextStep();
    const issued = await atOnce(Array.from({ length: 5 }, () => () => challenge(randomUUID())));
    expect(issued.map((r) => r.status).sort()).toEqual([201, 201, 201, 429, 429]);

    freshWindow();
    nextStep();
    const cs = [await newChallenge(), await newChallenge(), await newChallenge()];
    const f0 = await failures();
    for (let n = 0; n < 4; n++) await expect(act(cs[0]!, '000000')).rejects.toMatchObject(refused);
    await atOnce(cs.map((c) => () => settled(act(c, '000000'))));
    expect(await failures()).toBe(f0 + 5); // the fifth locks the person out: the codes of the other two are not even checked
  });

  it('STP-08 a step-up concurrent with a login, a refresh, an enrolment attempt of the same user, and a wrong code (commit-then-refuse) concurrent with a login: no deadlock, each outcome as expected', async () => {
    const failureCount = async () => (await admin.query<{ n: number }>('SELECT count(*)::int AS n FROM step_up_failed_verifications WHERE actor_user_id = $1', [resolver.id])).rows[0]!.n;
    /** Runs a pair 20 times; `check` is given the two outcomes of each run. A deadlock or any 5xx fails the run. */
    const series = async (name: string, prepare: () => Promise<() => Promise<[unknown, unknown]>>, check: (a: unknown, b: unknown, n: number) => void | Promise<void>) => {
      let waitedRuns = 0;
      for (let n = 0; n < 20; n++) {
        freshWindow();
        nextStep();
        const pair = await prepare();
        const sampled = await sampleOverlap(admin, pair);
        const [a, b] = sampled.value;
        for (const x of [a, b]) {
          if (x instanceof Error) expect(x.message, `${name}, run ${n + 1}: an unexpected error (a deadlock is 40P01)`).not.toMatch(/deadlock|40P01/i);
          if (typeof x === 'number') expect(x, `${name}, run ${n + 1}: a server error`).toBeLessThan(500);
        }
        await check(a, b, n);
        if (sampled.waited) waitedRuns++;
      }
      console.log(`STP-08 ${name}: 20 runs, no deadlock; a lock wait seen in ${waitedRuns} runs`);
    };

    // (1) A login with the code of this step, a step-up with the code of the next step: the step-up always succeeds, the login either order.
    await series(
      'login x step-up, two codes',
      async () => {
        const token = await loginStart();
        const c = await newChallenge();
        const next = totp(resolver.totpSecret!, h.clock.now() + 30_000);
        const now = code();
        return () => Promise.all([loginMfa(token, now), settled(act(c, next))]);
      },
      (login, stepUp) => {
        expect(stepUp).toBe('ok');
        expect([200, 401]).toContain(login);
      },
    );

    // (2) A refresh of the user's session and a step-up.
    await series(
      'refresh x step-up',
      async () => {
        const token = await loginStart();
        nextStep();
        const session = (await h.http().post('/auth/login/mfa').send({ mfaToken: token, code: code() })).body as { refreshToken: string };
        nextStep();
        const c = await newChallenge();
        const k = code();
        return () => Promise.all([h.http().post('/auth/refresh').send({ refreshToken: session.refreshToken }).then((r) => r.status), settled(act(c, k))]);
      },
      (refresh, stepUp) => {
        expect(refresh).toBe(200);
        expect(stepUp).toBe('ok');
      },
    );

    // (3) An enrolment attempt of the same user (already enrolled: refused, never a lock cycle) and a step-up.
    await series(
      'enrolment x step-up',
      async () => {
        const c = await newChallenge();
        const k = code();
        return () => Promise.all([h.http().post('/auth/mfa/enroll').set(bearer(resolverToken)).then((r) => r.status), settled(act(c, k))]);
      },
      (enrol, stepUp) => {
        expect(enrol, 'an enrolled user is refused, never re-enrolled').toBe(409);
        expect(stepUp).toBe('ok');
      },
    );

    // (4) A wrong code (the refusal is committed with its failure record) and a login of the same user with a valid code.
    const before = await failureCount();
    let runs = 0;
    await series(
      'wrong code x login',
      async () => {
        const token = await loginStart();
        const c = await newChallenge();
        const k = code();
        const wrong = String((Number(k) + 1) % 1_000_000).padStart(6, '0');
        return () => Promise.all([loginMfa(token, k), settled(act(c, wrong))]);
      },
      (login, stepUp) => {
        runs++;
        expect(login).toBe(200);
        expect(stepUp).toBe('refused');
      },
    );
    expect(await failureCount() - before, 'each wrong code left its committed failure record').toBe(runs);
  }, 300_000);
});
