import { mkdir, readdir, readFile, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { AnchorConflictError, AuditAnchorStore } from '../application/anchor-store.port';
import type { AuditAnchor } from '../domain/anchors';

const anchorFile = z.object({ tenantId: z.uuid(), seq: z.number().int().positive(), hash: z.string().regex(/^[0-9a-f]{64}$/), anchoredAt: z.string() });

/**
 * A simulated write-once store (ADR-010, ADR-015): one read-only file per anchor, created with an exclusive flag
 * so an anchor is never overwritten by the application. It lives on the application's host, so it is not
 * independent of whoever controls that host: a simulator, refused in production.
 */
export class SimulatedWormStore extends AuditAnchorStore {
  readonly name = 'worm-sim';
  readonly simulated = true;
  readonly enabled = true;

  constructor(private readonly dir: string) {
    super();
  }

  private tenantDir(tenantId: string): string {
    if (!z.uuid().safeParse(tenantId).success) throw new Error('invalid tenant id');
    return join(this.dir, tenantId);
  }

  async put(a: AuditAnchor): Promise<'written' | 'exists'> {
    const valid = anchorFile.parse(a);
    const dir = this.tenantDir(valid.tenantId);
    await mkdir(dir, { recursive: true });
    const file = join(dir, `${String(valid.seq).padStart(12, '0')}.json`);
    try {
      await writeFile(file, JSON.stringify(valid), { flag: 'wx', mode: 0o444 });
      return 'written';
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code !== 'EEXIST') throw e;
      const existing = anchorFile.parse(JSON.parse(await readFile(file, 'utf8')));
      if (existing.hash !== valid.hash) throw new AnchorConflictError(valid.tenantId, valid.seq);
      return 'exists';
    }
  }

  async list(tenantId: string): Promise<AuditAnchor[]> {
    const dir = this.tenantDir(tenantId);
    let names: string[];
    try {
      names = await readdir(dir);
    } catch (e) {
      if ((e as NodeJS.ErrnoException).code === 'ENOENT') return [];
      throw e;
    }
    const out: AuditAnchor[] = [];
    for (const n of names.filter((f) => f.endsWith('.json'))) {
      const a = anchorFile.parse(JSON.parse(await readFile(join(dir, n), 'utf8')));
      if (a.tenantId !== tenantId) throw new Error(`anchor ${n} belongs to another tenant`);
      out.push(a);
    }
    return out.sort((x, y) => x.seq - y.seq);
  }
}
