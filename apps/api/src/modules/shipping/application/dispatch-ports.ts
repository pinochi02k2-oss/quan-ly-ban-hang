import type { Tx } from '../../../shared/application/transaction';

export interface DispatchRow {
  id: string;
  versionId: string;
  decisionId: string;
  shippingAccountId: string;
  kind: 'INITIAL' | 'RETRY_FAILED';
  itemCount: number;
  succeededCount: number | null;
  notSubmittedCount: number | null;
  requestedBy: string;
  createdAt: Date;
  completedAt: Date | null;
}

export interface DispatchItemRow {
  id: string;
  dispatchId: string;
  approvalItemId: string;
  status: 'PENDING' | 'DONE';
  outcome: string | null;
  tries: number;
}

export abstract class DispatchRepository {
  abstract insert(tx: Tx, d: { tenantId: string; versionId: string; decisionId: string; shippingAccountId: string; kind: DispatchRow['kind']; approvalItemIds: string[]; requestedBy: string }): Promise<{ id: string; items: { id: string; approvalItemId: string }[] }>;
  abstract get(tx: Tx, id: string, lock?: boolean): Promise<DispatchRow | undefined>;
  abstract ofVersion(tx: Tx, versionId: string): Promise<DispatchRow[]>;
  abstract items(tx: Tx, dispatchId: string): Promise<DispatchItemRow[]>;
  abstract item(tx: Tx, id: string, lock?: boolean): Promise<DispatchItemRow | undefined>;
  abstract countTry(tx: Tx, id: string): Promise<number>;
  abstract markDone(tx: Tx, id: string, outcome: string): Promise<void>;
  abstract complete(tx: Tx, id: string, counts: { succeeded: number; notSubmitted: number }): Promise<void>;
}
