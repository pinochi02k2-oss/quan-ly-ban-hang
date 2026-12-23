import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { notFound } from '../../../shared/application/errors';
import { PiiCipher } from '../../../shared/application/pii';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { Outbox } from '../../outbox/application/outbox.port';
import { ineligibility } from '../domain/approval';
import { contentHash, itemHash, type FrozenItem, type FrozenRow } from '../domain/snapshot';
import { ApprovalLifecycle } from './approval-lifecycle';
import { Money } from '../../../shared/domain/money';
import { ExportRepository, LIVE_STATUSES, type BatchRow, type BatchSummary, type VersionStatus, type StoredItem, type VersionEventRow, type VersionRow } from './ports';
import { SnapshotBuilder } from './snapshot-builder';

export interface Actor {
  tenantId: string;
  userId: string | null;
}

const frozenRow: z.ZodType<FrozenRow> = z.object({
  orderRef: z.string(),
  customerName: z.string(),
  phone: z.string(),
  provinceCode: z.string(),
  provinceName: z.string(),
  districtCode: z.string(),
  wardCode: z.string(),
  wardName: z.string(),
  addressLine: z.string(),
  products: z.array(z.string()),
  variants: z.array(z.string()),
  quantities: z.array(z.number().int()),
  deliveryNotes: z.string(),
  shippingPreference: z.string(),
});

/**
 * Version mechanics (EXCEL §1, §6): generate an immutable version from live data, supersede the
 * previous one, and detect staleness by recomputing the content hash from live data.
 */
@Injectable()
export class VersionService {
  constructor(
    private readonly repo: ExportRepository,
    private readonly builder: SnapshotBuilder,
    private readonly pii: PiiCipher,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
    private readonly lifecycle: ApprovalLifecycle,
  ) {}

  /** The frozen items of a version with their sealed rows opened (for File A/B and the API view). */
  async openItems(tx: Tx, tenantId: string, versionId: string): Promise<OpenedItem[]> {
    return (await this.repo.itemsOf(tx, versionId)).map(({ rowEnc, ...i }) => ({ ...i, row: frozenRow.parse(JSON.parse(this.pii.open(tenantId, 'export.row', rowEnc))) }));
  }

  /** The content hash recomputed from live data for comparison with version `versionId` (its own submissions excluded). */
  async liveHash(tx: Tx, actor: Actor, livestreamId: string, versionId: string): Promise<string> {
    return contentHash(await this.builder.build(tx, actor, livestreamId, versionId));
  }

  /**
   * What the next version of a locked batch holds. It locks the orders, so it comes before the transaction's first audit
   * record: the shop's audit lock is always the last one taken, or two transactions can wait for each other (ADR-016 §6, DL-1).
   */
  nextItems(tx: Tx, actor: Actor, batch: BatchRow): Promise<FrozenItem[]> {
    return this.builder.buildLocked(tx, actor, batch.livestreamId);
  }

  /** Generates v(n+1) for a locked batch from its `nextItems` and makes it current; the previous current version is SUPERSEDED. */
  async generate(tx: Tx, actor: Actor, batch: BatchRow, items: FrozenItem[], reason: string): Promise<VersionRow> {
    const hash = contentHash(items);
    const calcVersion = items[0]?.money.calcVersion ?? 'FIN-1';
    const versionNo = await this.repo.nextVersionNo(tx, batch.id);
    const id = await this.repo.insertVersion(tx, {
      tenantId: actor.tenantId,
      batchId: batch.id,
      versionNo,
      contentHash: hash,
      calcVersion,
      orderCount: items.length,
      orderIds: items.map((i) => i.orderId),
      isSimulated: await this.repo.livestreamIsSimulated(tx, batch.livestreamId),
      generatedBy: actor.userId,
    });
    await this.repo.insertItems(
      tx,
      actor.tenantId,
      id,
      items.map(
        (i, n): Omit<StoredItem, 'id'> => ({
          position: n + 1,
          orderId: i.orderId,
          orderVersion: i.orderVersion,
          orderRef: i.row.orderRef,
          ...i.money,
          addressResult: i.addressResult,
          exceptionCodes: i.exceptionCodes,
          rowEnc: this.pii.seal(actor.tenantId, 'export.row', JSON.stringify(i.row)),
          itemHash: itemHash(i),
        }),
      ),
    );
    await this.repo.addEvent(tx, { tenantId: actor.tenantId, versionId: id, fromStatus: null, toStatus: 'GENERATED', reason, actorUserId: actor.userId });
    if (batch.currentVersionId) {
      const prev = await this.repo.getVersion(tx, batch.currentVersionId, true);
      if (prev && prev.status !== 'SUPERSEDED' && (LIVE_STATUSES.includes(prev.status) || prev.status === 'STALE')) {
        await this.repo.setStatus(tx, prev.id, 'SUPERSEDED');
        await this.repo.addEvent(tx, { tenantId: actor.tenantId, versionId: prev.id, fromStatus: prev.status, toStatus: 'SUPERSEDED', reason: `superseded by v${versionNo}`, actorUserId: actor.userId });
        await this.lifecycle.versionLeaving(tx, actor, prev, `superseded by v${versionNo}`);
      }
    }
    await this.repo.setCurrentVersion(tx, batch.id, id);
    await this.audit.record(tx, {
      tenantId: actor.tenantId,
      actorUserId: actor.userId,
      action: 'export.version_generated',
      entityType: 'export_version',
      entityId: id,
      data: { batchId: batch.id, versionNo, orderCount: items.length, contentHash: hash, reason },
    });
    await this.outbox.enqueue(tx, actor.tenantId, 'export.version_generated', { versionId: id, batchId: batch.id, versionNo });
    const v = await this.repo.getVersion(tx, id);
    if (!v) throw notFound();
    return v;
  }
}

/** `consolidation.completed` consumer: one batch per run, with v1. Idempotent. */
@Injectable()
export class CreateBatchForRun {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
    private readonly versions: VersionService,
  ) {}

  execute(actor: Actor, p: { runId: string; livestreamId: string }): Promise<{ batch: BatchRow; created: boolean }> {
    return this.tx.inTenant(actor, async (t) => {
      const existing = await this.repo.batchForRun(t, p.runId);
      if (existing) return { batch: existing, created: false };
      const id = await this.repo.createBatch(t, { tenantId: actor.tenantId, livestreamId: p.livestreamId, runId: p.runId });
      const batch = id ? await this.repo.getBatch(t, id, true) : await this.repo.batchForRun(t, p.runId);
      if (!batch) throw notFound();
      if (!id) return { batch, created: false };
      await this.versions.generate(t, actor, batch, await this.versions.nextItems(t, actor, batch), 'generated after consolidation');
      const after = await this.repo.getBatch(t, batch.id);
      if (!after) throw notFound();
      return { batch: after, created: true };
    });
  }
}

/**
 * Invalidation (ORDER_APPROVAL §6, EXCEL §6, ORD-02): after an order, ledger or policy change,
 * recompute each affected current version from live data; if the content hash moved, mark it STALE and
 * generate the next version automatically. Idempotent: an unchanged version is left alone.
 * Each batch has its own transaction, so no lock of one batch is held while the next is awaited (ADR-016 §6, DL-2). A failure
 * leaves the batches before it done; the next attempt finds them unchanged.
 */
@Injectable()
export class MarkStaleVersions {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
    private readonly versions: VersionService,
    private readonly outbox: Outbox,
    private readonly lifecycle: ApprovalLifecycle,
  ) {}

  async execute(actor: Actor, scope: { orderId: string } | { all: true }, cause: string): Promise<{ stale: number; regenerated: number }> {
    const candidates = await this.tx.inTenant(actor, async (t) => {
      if ('all' in scope) return this.repo.liveCurrentVersions(t);
      const live = await this.repo.livestreamOfOrder(t, scope.orderId);
      return live ? this.repo.liveCurrentVersions(t, live) : [];
    });
    const result = { stale: 0, regenerated: 0 };
    for (const c of candidates) {
      if (!(await this.tx.inTenant(actor, (t) => this.recheck(t, actor, c.batchId, cause)))) continue;
      result.stale++;
      result.regenerated++;
    }
    return result;
  }

  /** One batch. True when its current version no longer matched the live data, so the next one took its place. */
  private async recheck(t: Tx, actor: Actor, batchId: string, cause: string): Promise<boolean> {
    const batch = await this.repo.getBatch(t, batchId, true);
    const current = batch?.currentVersionId ? await this.repo.getVersion(t, batch.currentVersionId, true) : undefined;
    if (!batch || !current || !LIVE_STATUSES.includes(current.status)) return false;
    if ((await this.versions.liveHash(t, actor, batch.livestreamId, current.id)) === current.contentHash) return false;
    const items = await this.versions.nextItems(t, actor, batch);
    await this.repo.setStatus(t, current.id, 'STALE');
    await this.repo.addEvent(t, { tenantId: actor.tenantId, versionId: current.id, fromStatus: current.status, toStatus: 'STALE', reason: cause, actorUserId: actor.userId });
    await this.lifecycle.versionLeaving(t, actor, current, cause);
    await this.outbox.enqueue(t, actor.tenantId, 'export.version_stale', { versionId: current.id, batchId: batch.id, wasStatus: current.status, cause });
    await this.versions.generate(t, actor, { ...batch, currentVersionId: current.id }, items, `regenerated after: ${cause}`);
    return true;
  }
}

@Injectable()
export class RegenerateVersion {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
    private readonly versions: VersionService,
  ) {}

  execute(auth: AuthContext, batchId: string): Promise<VersionRow> {
    return this.tx.inTenant(auth, async (t) => {
      const batch = await this.repo.getBatch(t, batchId, true);
      if (!batch) throw notFound();
      const actor = { tenantId: auth.tenantId, userId: auth.userId };
      return this.versions.generate(t, actor, batch, await this.versions.nextItems(t, actor, batch), 'regenerated by staff');
    });
  }
}

export type OpenedItem = Omit<StoredItem, 'rowEnc'> & { row: FrozenRow };

export interface VersionTotals {
  orderCount: number;
  merchandiseTotal: string;
  netVerifiedPaid: string;
  outstandingMerchandise: string;
  finalCod: string;
}

export interface VersionView extends VersionRow {
  /** `ineligibleReasons`: why an item may not be approved (V-6), so a client never re-implements the rule. */
  items: (OpenedItem & { ineligibleReasons: string[] })[];
  /** ORDER_APPROVAL §8 totals bar: sums of the frozen values, computed here so no client adds money up. */
  totals: VersionTotals;
  events: VersionEventRow[];
}

@Injectable()
export class ReadExports {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly repo: ExportRepository,
    private readonly versions: VersionService,
  ) {}

  /** 404 for a livestream that is not this shop's (found by the cross-tenant suite: an empty 200 revealed existence). */
  batches(auth: AuthContext, livestreamId: string): Promise<BatchRow[]> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.repo.livestreamExists(t, livestreamId))) throw notFound();
      return this.repo.listBatches(t, livestreamId);
    });
  }

  /** The approval inbox: batches of the shop, newest first; optionally only those whose current version is in a status. */
  inbox(auth: AuthContext, statuses: VersionStatus[] | null): Promise<BatchSummary[]> {
    return this.tx.inTenant(auth, (t) => this.repo.batchInbox(t, { statuses, limit: 200 }));
  }

  batch(auth: AuthContext, id: string): Promise<BatchRow & { versions: VersionRow[] }> {
    return this.tx.inTenant(auth, async (t) => {
      const b = await this.repo.getBatch(t, id);
      if (!b) throw notFound();
      return { ...b, versions: await this.repo.versionsOf(t, id) };
    });
  }

  version(auth: AuthContext, id: string): Promise<VersionView> {
    return this.tx.inTenant(auth, async (t) => {
      const v = await this.repo.getVersion(t, id);
      if (!v) throw notFound();
      const items = await this.versions.openItems(t, auth.tenantId, id);
      const sum = (f: (i: OpenedItem) => string) => Money.sum(items.map((i) => Money.parse(f(i)))).toString();
      const totals = { orderCount: items.length, merchandiseTotal: sum((i) => i.merchandiseTotal), netVerifiedPaid: sum((i) => i.netVerifiedPaid), outstandingMerchandise: sum((i) => i.outstandingMerchandise), finalCod: sum((i) => i.finalCod) };
      return { ...v, items: items.map((i) => ({ ...i, ineligibleReasons: ineligibility(i) })), totals, events: await this.repo.eventsOf(t, id) };
    });
  }

  /** V-5 building block: does the stored hash still match a fresh recomputation from live data? */
  freshness(auth: AuthContext, id: string): Promise<{ contentHash: string; liveHash: string; fresh: boolean }> {
    return this.tx.inTenant(auth, async (t) => {
      const v = await this.repo.getVersion(t, id);
      if (!v) throw notFound();
      const b = await this.repo.getBatch(t, v.batchId);
      if (!b) throw notFound();
      const live = await this.versions.liveHash(t, { tenantId: auth.tenantId, userId: auth.userId }, b.livestreamId, v.id);
      return { contentHash: v.contentHash, liveHash: live, fresh: live === v.contentHash };
    });
  }
}
