import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { Outbox } from '../../outbox/application/outbox.port';
import { carrierRows, carrierSheet, shopSummarySheets, type Excluded, type ExportContext } from '../domain/workbooks';
import { ExcelWriter } from './excel-writer';
import { ExportRepository, FileStore, LIVE_STATUSES, type ExportFileKind, type ExportFileRow, type VersionRow } from './ports';
import { VersionService, type Actor } from './versions';

export interface GeneratedFiles {
  files: ExportFileRow[];
  created: boolean;
  /** Why nothing was generated (a version that is no longer live); null otherwise. */
  skipped: string | null;
}

/**
 * `export.version_generated` consumer (EXCEL §3–§5): builds File A (shop summary) and one File B per
 * published carrier template from the version's frozen items only, stores the exact bytes under a
 * tenant-prefixed key and records each file with its SHA-256. Idempotent: a version has its files once.
 * Orders that fail a carrier template are excluded from that File B and listed in File A Statistics.
 */
@Injectable()
export class GenerateExportFiles {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
    private readonly versions: VersionService,
    private readonly writer: ExcelWriter,
    private readonly store: FileStore,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
  ) {}

  execute(actor: Actor, versionId: string): Promise<GeneratedFiles> {
    return this.tx.inTenant(actor, async (t) => {
      const v = await this.repo.getVersion(t, versionId, true);
      if (!v) throw notFound();
      const existing = await this.repo.filesOf(t, v.id);
      if (existing.length > 0) return { files: existing, created: false, skipped: null };
      if (!LIVE_STATUSES.includes(v.status)) return { files: [], created: false, skipped: `version is ${v.status}` };
      const batch = await this.repo.getBatch(t, v.batchId);
      if (!batch) throw notFound();
      const items = await this.versions.openItems(t, actor.tenantId, v.id);
      const ctx: ExportContext = {
        ...(await this.repo.headerFacts(t, batch.livestreamId)),
        batchId: batch.id,
        versionNo: v.versionNo,
        versionStatus: v.status,
        generatedAt: v.generatedAt,
        calcVersion: v.calcVersion,
        contentHash: v.contentHash,
        isSimulated: v.isSimulated,
      };
      const prefix = `t/${actor.tenantId}/exports/${batch.id}/${v.id}`;
      const ids: string[] = [];
      const excluded: Excluded[] = [];
      const carriers: { carrierCode: string; included: number }[] = [];
      for (const template of await this.repo.carrierTemplates(t)) {
        const r = carrierRows(template, items);
        const bytes = await this.writer.write({ sheets: [carrierSheet(template, r.rows)], simulatedBanner: v.isSimulated });
        ids.push(
          await this.save(t, actor, v, bytes, `${prefix}/carrier-import-${template.carrierCode}.xlsx`, 'CARRIER_IMPORT', {
            carrierCode: template.carrierCode,
            templateId: template.templateId,
            templateVersion: template.version,
            rowCount: r.rows.length,
            excludedCount: r.excluded.length,
          }),
        );
        excluded.push(...r.excluded);
        carriers.push({ carrierCode: template.carrierCode, included: r.included.length });
      }
      const summary = await this.writer.write({ sheets: shopSummarySheets(ctx, items, carriers, excluded), simulatedBanner: v.isSimulated });
      ids.unshift(
        await this.save(t, actor, v, summary, `${prefix}/shop-summary.xlsx`, 'SHOP_SUMMARY', { carrierCode: null, templateId: null, templateVersion: null, rowCount: items.length, excludedCount: excluded.length }),
      );
      const files = await this.repo.filesOf(t, v.id);
      await this.audit.record(t, {
        tenantId: actor.tenantId,
        actorUserId: actor.userId,
        action: 'export.files_generated',
        entityType: 'export_version',
        entityId: v.id,
        data: { files: files.map((f) => ({ id: f.id, kind: f.kind, carrierCode: f.carrierCode, sha256: f.sha256, rowCount: f.rowCount, excludedCount: f.excludedCount })) },
      });
      await this.outbox.enqueue(t, actor.tenantId, 'export.files_generated', { versionId: v.id, fileIds: ids });
      return { files, created: true, skipped: null };
    });
  }

  private async save(
    t: Tx,
    actor: Actor,
    v: VersionRow,
    bytes: Buffer,
    key: string,
    kind: ExportFileKind,
    f: Pick<ExportFileRow, 'carrierCode' | 'templateId' | 'templateVersion' | 'rowCount' | 'excludedCount'>,
  ): Promise<string> {
    const stored = await this.store.put(t, actor.tenantId, key, bytes);
    return this.repo.insertFile(t, { tenantId: actor.tenantId, versionId: v.id, kind, storageKey: key, ...stored, ...f });
  }
}

@Injectable()
export class ListExportFiles {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
  ) {}

  execute(auth: AuthContext, versionId: string): Promise<ExportFileRow[]> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.repo.getVersion(t, versionId))) throw notFound();
      return this.repo.filesOf(t, versionId);
    });
  }
}

export interface Download {
  filename: string;
  sha256: string;
  bytes: Buffer;
}

/** Streams a stored file after checking its bytes still match the recorded checksum; every download is audited (EXCEL §5). */
@Injectable()
export class DownloadExportFile {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
    private readonly store: FileStore,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, fileId: string): Promise<Download> {
    return this.tx.inTenant(auth, async (t) => {
      const f = await this.repo.getFile(t, fileId);
      if (!f) throw notFound();
      const v = await this.repo.getVersion(t, f.versionId);
      const bytes = await this.store.get(t, f.storageKey);
      if (!v || !bytes) throw notFound();
      if (createHash('sha256').update(bytes).digest('hex') !== f.sha256) throw new Error(`export file ${f.id}: stored bytes do not match the recorded checksum`);
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'export.file_downloaded',
        entityType: 'export_file',
        entityId: f.id,
        data: { versionId: f.versionId, kind: f.kind, carrierCode: f.carrierCode, sha256: f.sha256 },
      });
      const name = f.kind === 'SHOP_SUMMARY' ? 'tong-hop-don' : `van-chuyen-${f.carrierCode ?? ''}`;
      return { filename: `${name}-v${v.versionNo}-${f.sha256.slice(0, 8)}.xlsx`, sha256: f.sha256, bytes };
    });
  }
}
