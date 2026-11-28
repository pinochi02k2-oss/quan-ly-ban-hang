import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import { PiiCipher } from '../../../shared/application/pii';
import type { Tx } from '../../../shared/application/transaction';
import { itemHash, type FrozenRow } from '../domain/snapshot';
import { ApprovalRepository, type SubmissionFacts } from './approval-ports';
import { SnapshotBuilder } from './snapshot-builder';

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

/** Version statuses during which an approved item may be submitted. */
const SUBMITTABLE_VERSION = new Set(['APPROVED', 'PARTIALLY_APPROVED', 'SUBMITTING', 'PARTIALLY_SUBMITTED']);

export type GateRefusal = 'NOT_FOUND' | 'ITEM_NOT_APPROVED' | 'DECISION_NOT_APPROVING' | 'APPROVAL_INVALIDATED' | 'VERSION_NOT_CURRENT' | 'VERSION_NOT_SUBMITTABLE';

export interface OpenedSubmission extends SubmissionFacts {
  row: FrozenRow;
}

/**
 * The approval side of carrier submission (ORDER_APPROVAL §7): layer 1 checks that an approval item may
 * be submitted at all, and layer 2 re-computes the order from live data and compares it with the frozen
 * item. The exports module owns this data; the shipping module only asks.
 */
@Injectable()
export class SubmissionGate {
  constructor(
    private readonly approvals: ApprovalRepository,
    private readonly builder: SnapshotBuilder,
    private readonly pii: PiiCipher,
  ) {}

  async load(tx: Tx, tenantId: string, approvalItemId: string): Promise<{ ok: true; facts: OpenedSubmission } | { ok: false; refusal: GateRefusal; facts?: SubmissionFacts }> {
    const f = await this.approvals.submissionFacts(tx, approvalItemId);
    if (!f) return { ok: false, refusal: 'NOT_FOUND' };
    const refusal = layerOne(f);
    if (refusal) return { ok: false, refusal, facts: f };
    return { ok: true, facts: { ...f, row: frozenRow.parse(JSON.parse(this.pii.open(tenantId, 'export.row', f.rowEnc))) } };
  }

  /** Layer 2: does the order, computed now from live data, still equal what was approved? */
  async stillFresh(tx: Tx, actor: { tenantId: string; userId: string | null }, f: SubmissionFacts): Promise<boolean> {
    const live = await this.builder.buildOrder(tx, actor, f.orderId);
    return live !== undefined && live.orderVersion === f.orderVersion && live.money.finalCod === f.finalCod && itemHash(live) === f.itemHash;
  }

  approvedItemIds(tx: Tx, decisionId: string): Promise<string[]> {
    return this.approvals.approvedItemIds(tx, decisionId);
  }
}

export function layerOne(f: SubmissionFacts): GateRefusal | null {
  if (f.outcome !== 'APPROVED') return 'ITEM_NOT_APPROVED';
  if (f.resultingStatus === 'REJECTED') return 'DECISION_NOT_APPROVING';
  if (f.invalidated) return 'APPROVAL_INVALIDATED';
  if (!f.isCurrent) return 'VERSION_NOT_CURRENT';
  if (!SUBMITTABLE_VERSION.has(f.versionStatus)) return 'VERSION_NOT_SUBMITTABLE';
  return null;
}
