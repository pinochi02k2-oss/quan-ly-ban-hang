import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { AuthContext } from '../src/shared/domain/auth-context';
import type { Tx } from '../src/shared/application/transaction';
import { ImportComments, parseCommentsCsv } from '../src/modules/live/application/use-cases';
import type { NewComment } from '../src/modules/live/application/ports';
import { PgSocialAccountRepository } from '../src/modules/integrations/infrastructure/pg-integrations';
import { PgLiveRepository } from '../src/modules/live/infrastructure/pg-live.repository';

/**
 * 11.G (ADR-016 §3.9) without a database: which flag the import hands to the comment pipeline, and which database
 * refusals become SIMULATION_NOT_ALLOWED. The same rules against PostgreSQL are in simulated-import.test.ts.
 */
const GUARD_MESSAGE = 'simulated data is not allowed in production (table live_comments)';

type Args = ConstructorParameters<typeof ImportComments>;

/** ImportComments over stand-ins; returns the comments given to CommentProcessor.intake. */
async function importWith(account: { platform: string; isSimulated: boolean }, comments: Parameters<ImportComments['execute']>[2]) {
  const seen: Omit<NewComment, 'tenantId'>[] = [];
  const useCase = new ImportComments(
    { inTenant: (_scope: unknown, fn: (t: unknown) => unknown) => fn({}) } as unknown as Args[0],
    { get: async () => ({ id: 'acc-1', ...account }) } as unknown as Args[1],
    {
      lockLive: async () => ({ id: 'live-1', status: 'LIVE', socialAccountId: 'acc-1' }),
      holdBuyers: async () => [],
      lockComments: async () => undefined,
      intake: async (_t: unknown, _actor: unknown, c: Omit<NewComment, 'tenantId'>) => {
        seen.push(c);
        return { outcome: 'new', commentId: 'c' };
      },
      processPending: async () => ({ ordered: 0, review: 0, noIntent: 0 }),
    } as unknown as Args[2],
    { now: () => 0 } as unknown as Args[3],
  );
  await useCase.execute({ tenantId: 't', userId: 'u' } as unknown as AuthContext, 'live-1', comments);
  return seen;
}

const typed = (platformCommentId: string | null) => ({ platformCommentId, authorPlatformId: null, authorName: 'Lan', text: 'A12', platformCreatedAt: null });

/** insertComment over a connection whose INSERT fails with `err`; returns what the caller sees. */
const insertFailing = async (err: Error): Promise<unknown> => {
  const tx = { query: () => Promise.reject(err) } as unknown as Tx;
  const c: NewComment = { tenantId: 't', livestreamId: 'l', platform: 'FACEBOOK_PAGE', platformCommentId: 'c', authorPlatformId: 'a', authorName: 'Lan', rawText: 'A12', platformCreatedAt: null, webhookEventId: null, isSimulated: true };
  return new PgLiveRepository().insertComment(tx, c).then(
    () => undefined,
    (e: unknown) => e,
  );
};
/** The same for connecting a simulated account. */
const connectFailing = async (err: Error): Promise<unknown> => {
  const tx = { query: () => Promise.reject(err) } as unknown as Tx;
  return new PgSocialAccountRepository().insert(tx, { tenantId: 't', platform: 'FACEBOOK_PAGE', externalId: 'p', displayName: 'Page', isSimulated: true, connectedBy: 'u' }).then(
    () => undefined,
    (e: unknown) => e,
  );
};
const pgError = (code: string, message: string) => Object.assign(new Error(message), { code });

describe('simulated flag on imported comments, without a database (11.G, ADR-016 §3.9)', () => {
  it('SIMC-01/02 a simulated account: CSV and JSON comments are simulated, with and without a platform id', async () => {
    const csv = parseCommentsCsv('comment_id,author_name,text\nfb-1,Lan,A12\n,Mai,A12');
    const seen = await importWith({ platform: 'FACEBOOK_PAGE', isSimulated: true }, [typed('fb-2'), typed(null), ...csv]);
    expect(seen.map((c) => [c.platform, c.isSimulated])).toEqual([
      ['FACEBOOK_PAGE', true],
      ['MANUAL', true],
      ['FACEBOOK_PAGE', true],
      ['MANUAL', true],
    ]);
  });

  it('SIMC-03 an account that is not simulated: the comments are real', async () => {
    const seen = await importWith({ platform: 'MANUAL', isSimulated: false }, [typed('m-1'), typed(null)]);
    expect(seen.map((c) => c.isSimulated)).toEqual([false, false]);
  });

  it('SIMC-05 the refusal of the simulation guard becomes 409 SIMULATION_NOT_ALLOWED', async () => {
    expect(await insertFailing(pgError('42501', GUARD_MESSAGE))).toMatchObject({ kind: 'CONFLICT', code: 'SIMULATION_NOT_ALLOWED' });
  });

  it('SIMC-09 connecting an account follows the same two rules, and an account held elsewhere is still SOCIAL_ACCOUNT_UNAVAILABLE', async () => {
    expect(await connectFailing(pgError('42501', 'simulated data is not allowed in production (table social_accounts)'))).toMatchObject({ kind: 'CONFLICT', code: 'SIMULATION_NOT_ALLOWED' });
    for (const message of ['new row violates row-level security policy for table "social_accounts"', 'permission denied for table social_accounts']) {
      const err = pgError('42501', message);
      expect(await connectFailing(err)).toBe(err);
    }
    expect(await connectFailing(pgError('23505', 'duplicate key value violates unique constraint'))).toMatchObject({ kind: 'CONFLICT', code: 'SOCIAL_ACCOUNT_UNAVAILABLE' });
  });

  it('SIMC-06 any other refusal passes through unchanged', async () => {
    for (const err of [
      pgError('42501', 'new row violates row-level security policy for table "live_comments"'),
      pgError('42501', 'permission denied for table live_comments'),
      pgError('23514', GUARD_MESSAGE),
    ])
      expect(await insertFailing(err)).toBe(err);
  });

  it('the migrations that define the guard raise the text the repository recognises', () => {
    const dir = resolve(__dirname, '../../../packages/db/migrations');
    const defining = readdirSync(dir)
      .filter((f) => f.endsWith('.sql'))
      .map((f) => readFileSync(join(dir, f), 'utf8'))
      .filter((sql) => /CREATE (OR REPLACE )?FUNCTION (public\.)?forbid_simulated_in_production\(/.test(sql));
    expect(defining.length).toBeGreaterThanOrEqual(2); // 0011, restated by 0040
    for (const sql of defining) expect(sql).toContain("RAISE EXCEPTION 'simulated data is not allowed in production (table %)', TG_TABLE_NAME USING ERRCODE = '42501'");
  });
});
