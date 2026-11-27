import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { execute, queryOne } from '../../../shared/infrastructure/db/sql';
import { FileStore } from '../application/ports';

/** FileStore on PostgreSQL (`stored_files`, RLS, write-once). The checksum is computed here from the exact bytes stored (EXP-07). */
@Injectable()
export class PgFileStore extends FileStore {
  async put(tx: Tx, tenantId: string, key: string, bytes: Buffer): Promise<{ sha256: string; byteSize: number }> {
    if (!key.startsWith(`t/${tenantId}/`)) throw new Error('storage key must carry the tenant prefix');
    const sha256 = createHash('sha256').update(bytes).digest('hex');
    await execute(tx, 'INSERT INTO stored_files (tenant_id, storage_key, content, sha256, byte_size) VALUES ($1, $2, $3, $4, $5)', [tenantId, key, bytes, sha256, bytes.length]);
    return { sha256, byteSize: bytes.length };
  }

  async get(tx: Tx, key: string): Promise<Buffer | undefined> {
    return (await queryOne(tx, z.object({ content: z.instanceof(Buffer) }), 'SELECT content FROM stored_files WHERE storage_key = $1', [key]))?.content;
  }
}
