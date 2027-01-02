import { z } from 'zod';
import type { INestApplicationContext } from '@nestjs/common';
import { ProcessWebhookEvent } from './modules/live/application/use-cases';
import { ConsolidateLivestream } from './modules/live/application/consolidation';
import { ApplyAiReview } from './modules/live/application/apply-ai-review';
import { RefreshOrderSummaries } from './modules/orders/application/use-cases';
import { CreateBatchForRun, MarkStaleVersions } from './modules/exports/application/versions';
import { GenerateExportFiles } from './modules/exports/application/files';
import { OpenApprovalRequest } from './modules/exports/application/approvals';
import { NotifyApprovalEvent, NotifyChangeDecided, NotifyChangeEnded, NotifyChangeRequested, NotifyFollowUpHandedToStaff, NotifyImportWarning } from './modules/notifications/application/notifications';
import { SweepImportWarning } from './modules/operations/application/import-warning';
import { FinishCancellation } from './modules/order-changes/application/cancellation-use-cases';
import { RecordShipmentOutcome } from './modules/risk/application/risk';
import { RunFollowUps, StopFollowUps } from './modules/shipping/application/followup';
import { RunRetention } from './modules/privacy/application/privacy';
import { AnchorAuditHead } from './modules/audit/application/use-cases/audit-queries';
import { ProcessDispatchItem } from './modules/shipping/application/dispatch';
import { CheckPostSubmissionChange, CheckPostSubmissionChangeForTenant, CreateShipment, PollActiveShipments } from './modules/shipping/application/tracking';
import { RunDueLookups } from './modules/shipping/application/lookups';
import type { OutboxHandlers } from './modules/outbox/application/outbox-dispatcher.port';

/** Outbox consumers. Most are still no-ops; real consumers (Excel, carrier submission, …) arrive in later phases. */
export function buildHandlers(app: INestApplicationContext): OutboxHandlers {
  const webhookEvent = z.object({ webhookEventId: z.uuid() });
  const livestreamEvent = z.object({ livestreamId: z.uuid() });
  const orderEvent = z.object({ orderId: z.uuid() });
  const changeRequestEvent = z.object({ changeRequestId: z.uuid() });
  const warningEvent = z.object({ warningId: z.uuid() });
  const runEvent = z.object({ runId: z.uuid(), livestreamId: z.uuid() });
  const versionEvent = z.object({ versionId: z.uuid() });
  const decisionEvent = z.object({ decisionId: z.uuid(), versionId: z.uuid() });
  // 7.8: in-app notifications; Phase 8 adds carrier submission to approval.granted.
  const notifyDecision = (topic: 'approval.granted' | 'approval.rejected' | 'approval.invalidated') => async (event: { id: string; tenantId: string; payload: unknown }) => {
    await app.get(NotifyApprovalEvent).execute(event.tenantId, { topic, id: event.id, payload: decisionEvent.parse(event.payload) });
  };
  // 7.4: any order or ledger change re-checks the export version of the order's livestream (ORD-02).
  const recheck = (cause: string) => async (event: { tenantId: string; payload: unknown }) => {
    const actor = { tenantId: event.tenantId, userId: null };
    const { orderId } = orderEvent.parse(event.payload);
    await app.get(MarkStaleVersions).execute(actor, { orderId }, cause);
    // 8.4: an order that already shipped and changed its money needs a person (POST_SUBMISSION_FINANCIAL_CHANGE).
    await app.get(CheckPostSubmissionChange).execute(actor, orderId, true);
  };
  // Step E2 of 11.E: something happened that the approved cancellation of an order may have waited for.
  const finishCancellation = async (event: { tenantId: string; payload: unknown }) => {
    await app.get(FinishCancellation).after(event.tenantId, orderEvent.parse(event.payload).orderId);
  };
  return {
    'membership.roles_changed': () => Promise.resolve(),
    // Phase 7 consumers: invalidate affected export versions (ORDER_APPROVAL_WORKFLOW), refresh projections.
    'order.created': recheck('order created'),
    'order.changed': recheck('order changed'),
    // ADR-016 §3.1 (11.D-A5): a decision has just compared the orders that it confirms. Only a confirmation by hand is looked at.
    'order.confirmed': (event) => (event.payload.source === 'approval' ? Promise.resolve() : recheck('order confirmed')(event)),
    'order.cancelled': recheck('order cancelled'),
    // Steps E1 and E2 of 11.E: a request to change or to cancel an order that a carrier has. The order itself sends `order.changed` and
    // `order.cancelled`.
    'order.change_requested': async (event) => {
      await app.get(NotifyChangeRequested).execute(event.tenantId, { id: event.id, ...changeRequestEvent.parse(event.payload) });
    },
    'order.change_decided': async (event) => {
      await app.get(NotifyChangeDecided).execute(event.tenantId, { id: event.id, ...changeRequestEvent.parse(event.payload) });
    },
    'order.change_ended': async (event) => {
      await app.get(NotifyChangeEnded).execute(event.tenantId, { id: event.id, ...changeRequestEvent.parse(event.payload) });
    },
    // Phase 7: a ledger change marks affected export/approval versions stale (COD-12).
    'payment.recorded': recheck('payment recorded'),
    'payment.verified': async (event) => {
      await recheck('payment verified')(event);
      await finishCancellation(event);
    },
    'payment.rejected': async (event) => {
      await recheck('payment rejected')(event);
      await finishCancellation(event);
    },
    'payment.refund_recorded': recheck('refund recorded'),
    // Step 6.4: stored webhook events become comments, then orders or review items (idempotent).
    'webhook.received': async (event) => {
      await app.get(ProcessWebhookEvent).execute(event.tenantId, webhookEvent.parse(event.payload).webhookEventId);
    },
    // Step 6.9: open orders' payment summaries follow the newly approved policy.
    'policy.activated': async (event) => {
      await app.get(RefreshOrderSummaries).execute(event.tenantId);
      await app.get(MarkStaleVersions).execute({ tenantId: event.tenantId, userId: null }, { all: true }, 'policy activated');
      // O-07, CNF-20: an order already at the carrier whose COD the new policy changes needs a person.
      await app.get(CheckPostSubmissionChangeForTenant).execute({ tenantId: event.tenantId, userId: null });
    },
    // 7.1: consolidation of the livestream's orders (FR-LIVE-3); idempotent per livestream.
    'livestream.ended': async (event) => {
      await app.get(ConsolidateLivestream).execute({ tenantId: event.tenantId, userId: null }, livestreamEvent.parse(event.payload).livestreamId, 'LIVESTREAM_ENDED');
    },
    // 7.4: one export batch per consolidation run, with v1.
    'consolidation.completed': async (event) => {
      await app.get(CreateBatchForRun).execute({ tenantId: event.tenantId, userId: null }, runEvent.parse(event.payload));
    },
    // 7.5: File A and File B of each new version (idempotent; a version no longer live is skipped).
    'export.version_generated': async (event) => {
      await app.get(GenerateExportFiles).execute({ tenantId: event.tenantId, userId: null }, versionEvent.parse(event.payload).versionId);
    },
    // 7.6: a version with its files waits for a manager's decision.
    'export.files_generated': async (event) => {
      await app.get(OpenApprovalRequest).execute({ tenantId: event.tenantId, userId: null }, versionEvent.parse(event.payload).versionId);
    },
    // 7.8: approvers are notified in-app. Phase 8: approval.granted also queues carrier submission of approved items only.
    'approval.requested': async (event) => {
      await app.get(NotifyApprovalEvent).execute(event.tenantId, { topic: 'approval.requested', id: event.id, payload: versionEvent.parse(event.payload) });
    },
    'approval.granted': notifyDecision('approval.granted'),
    'approval.rejected': notifyDecision('approval.rejected'),
    'approval.invalidated': notifyDecision('approval.invalidated'),
    // 8.2: carrier submission outcomes. Consumers (tracking, notifications, COD alerts) arrive in 8.3–8.4.
    // 8.4: every successful submission becomes a shipment (a COD mismatch opens an exception there).
    'carrier.item_succeeded': async (event) => {
      const p = z.object({ resultId: z.uuid(), orderId: z.uuid().optional() }).parse(event.payload);
      const actor = { tenantId: event.tenantId, userId: null };
      await app.get(CreateShipment).execute(actor, p.resultId);
      // ADR-016 N-2 (ONE-60), OD-7 (5): once the parcel exists, a COD that changed while the carrier was asked, or while a File B result
      // was on its way, opens POST_SUBMISSION_FINANCIAL_CHANGE.
      if (p.orderId) await app.get(CheckPostSubmissionChange).execute(actor, p.orderId);
    },
    'carrier.item_failed': () => Promise.resolve(),
    'carrier.cod_mismatch': () => Promise.resolve(),
    // 11.B.11 (O-07): an exception opened on a carrier result row; notification consumers come with the web screens.
    'carrier.exception_opened': () => Promise.resolve(),
    // 12b: a hold was opened on an order; the notification and the work list come with the web screens.
    'order.hold_opened': () => Promise.resolve(),
    // Also when a late waybill was kept: `order.late_waybill_kept` is sent together with it.
    'order.hold_resolved': finishCancellation,
    // ADR-016 K-6 (N-2): after a late waybill is kept, the post-submission COD check runs for the order (POST_SUBMISSION_FINANCIAL_CHANGE).
    'order.late_waybill_kept': async (event) => {
      await app.get(CheckPostSubmissionChange).execute({ tenantId: event.tenantId, userId: null }, orderEvent.parse(event.payload).orderId);
    },
    // Q11: an adoption contradicted a verified absence; the incident is in the audit log, a notification comes with the web screens.
    'carrier.absence_declaration_incident': () => Promise.resolve(),
    // 8.3: one job per dispatched item; unsettled outcomes throw and are retried by the outbox with backoff.
    'carrier.submit_item': async (event) => {
      await app.get(ProcessDispatchItem).execute(event.tenantId, z.object({ dispatchItemId: z.uuid() }).parse(event.payload).dispatchItemId);
    },
    'shipping.dispatch_completed': () => Promise.resolve(),
    // 9.4: delivery outcomes become explainable customer risk events (idempotent per shipment and kind).
    // 9.5: a final status stops every open follow-up of the shipment at once.
    'shipment.status_changed': async (event) => {
      // An event from before E2 has no order in it. There was no cancellation to finish then, and no parcel that left CANCELLED.
      const { orderId, from, ...p } = z.object({ shipmentId: z.uuid(), orderId: z.uuid().optional(), from: z.string().optional(), to: z.string() }).parse(event.payload);
      await app.get(StopFollowUps).execute(event.tenantId, p);
      await app.get(RecordShipmentOutcome).execute(event.tenantId, p);
      if (!orderId) return;
      await app.get(FinishCancellation).after(event.tenantId, orderId);
      // 11.E-B4: a parcel that was cancelled is on its way after all. Its money counts again.
      if (from === 'CANCELLED') await app.get(CheckPostSubmissionChange).execute({ tenantId: event.tenantId, userId: null }, orderId);
    },
    // 9.5: scheduled per shop like tracking.poll: start follow-ups for stalled shipments and run the due ones.
    'followup.tick': async (event) => {
      await app.get(RunFollowUps).execute({ tenantId: event.tenantId });
    },
    'followup.handed_to_staff': async (event) => {
      const payload = z
        .object({ followupId: z.uuid(), shipmentId: z.uuid(), waybill: z.string(), carrierCode: z.string(), reason: z.enum(['NO_CHANNEL', 'LEVELS_EXHAUSTED']), level: z.number().int() })
        .parse(event.payload);
      await app.get(NotifyFollowUpHandedToStaff).execute(event.tenantId, { id: event.id, payload });
    },
    // 10.5: scheduled daily per shop: redact raw personal text past its retention period.
    'privacy.retention': async (event) => {
      await app.get(RunRetention).execute({ tenantId: event.tenantId });
    },
    // 13.F (OD-8): rows of a File B wait for an import that is blocked; and the import is possible again.
    'shipping.import_blocked': async (event) => {
      await app.get(NotifyImportWarning).execute(event.tenantId, { id: event.id, ...warningEvent.parse(event.payload), blocked: true });
    },
    'shipping.import_possible': async (event) => {
      await app.get(NotifyImportWarning).execute(event.tenantId, { id: event.id, ...warningEvent.parse(event.payload), blocked: false });
    },
    // 13.F (F-5): scheduled daily per shop: the COD check of every order that is at a carrier, for an event that was lost; before it, the
    // end of a warning whose authorization expired.
    'shipping.cod_sweep': async (event) => {
      await app.get(SweepImportWarning).execute(event.tenantId);
      await app.get(CheckPostSubmissionChangeForTenant).execute({ tenantId: event.tenantId, userId: null }, 'SWEEP');
    },
    // 10.7: scheduled per shop (hourly is the proposed setting): copy the audit head to the write-once store (ADR-015).
    'audit.anchor': async (event) => {
      await app.get(AnchorAuditHead).execute({ tenantId: event.tenantId });
    },
    // 9.3: no consumer yet (dashboards count sent messages from the table).
    'message.sent': () => Promise.resolve(),
    // 9.2: the module owning the subject applies an accepted AI proposal through its own use case.
    'ai.review_decided': async (event) => {
      const e = z
        .object({ reviewId: z.uuid(), task: z.string(), subjectType: z.string(), subjectId: z.uuid(), decision: z.enum(['ACCEPTED', 'REJECTED']), decidedBy: z.uuid() })
        .parse(event.payload);
      await app.get(ApplyAiReview).execute(event.tenantId, e);
    },
    'shipment.exception_opened': () => Promise.resolve(),
    // Scheduled per shop (every 30 min, AUTOMATION_WORKFLOWS §4): poll every active shipment.
    'tracking.poll': async (event) => {
      await app.get(PollActiveShipments).execute({ tenantId: event.tenantId, userId: null });
    },
    'export.version_stale': () => Promise.resolve(),
    // 11.B.8b: scheduled per shop (every 30 s, founder decision Q3): the due lookups of UNKNOWN carrier rows; never a send.
    'carrier.lookups_due': async (event) => {
      await app.get(RunDueLookups).execute({ tenantId: event.tenantId, userId: null });
    },
  };
}
