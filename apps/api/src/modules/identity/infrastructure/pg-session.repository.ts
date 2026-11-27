import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryOne } from '../../../shared/infrastructure/db/sql';
import { SessionRepository, type RotationResult } from '../application/ports';

const rotationRow = z.object({
  o_status: z.enum(['ok', 'invalid', 'reused', 'expired', 'inactive']),
  o_user_id: z.string().nullable(),
  o_tenant_id: z.string().nullable(),
  o_membership_id: z.string().nullable(),
});

@Injectable()
export class PgSessionRepository extends SessionRepository {
  async create(tx: Tx, s: { tenantId: string; userId: string; familyId: string; tokenHash: string; ttlSeconds: number }): Promise<void> {
    await execute(
      tx,
      `INSERT INTO refresh_tokens (tenant_id, user_id, family_id, token_hash, expires_at)
       VALUES ($1, $2, $3, $4, now() + make_interval(secs => $5))`,
      [s.tenantId, s.userId, s.familyId, s.tokenHash, s.ttlSeconds],
    );
  }

  async rotate(tx: Tx, oldHash: string, newHash: string, ttlSeconds: number): Promise<RotationResult> {
    const r = await queryOne(tx, rotationRow, 'SELECT * FROM auth_rotate_refresh_token($1, $2, $3)', [oldHash, newHash, ttlSeconds]);
    if (!r) throw new Error('auth_rotate_refresh_token returned no row');
    return { status: r.o_status, userId: r.o_user_id, tenantId: r.o_tenant_id, membershipId: r.o_membership_id };
  }

  async revokeAllForUser(tx: Tx, userId: string): Promise<void> {
    await execute(tx, 'UPDATE refresh_tokens SET revoked_at = now() WHERE user_id = $1 AND revoked_at IS NULL', [userId]);
  }
}
