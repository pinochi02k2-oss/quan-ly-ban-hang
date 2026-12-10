import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { FileStore } from '../../exports/application/ports';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { Outbox } from '../../outbox/application/outbox.port';
import { clientOrderCode } from '../domain/carrier';
import { parseResultCsv, ResultFileError } from '../domain/result-import';
import { CarrierResultRepository, OrderAlreadySubmittedError } from './ports';
import { ImportBlockRepository, ResultImportRepository, type ImportOutcome, type ResultImportRow, type ResultImportView } from './result-import-ports';

/** A version may receive portal results while it is approved, or partially submitted (some items went through the API). */
const IMPORTABLE = new Set(['APPROVED', 'PARTIALLY_APPROVED', 'PARTIALLY_SUBMITTED']);

/**
 * The manual fallback (EXCEL_EXPORT_SPECIFICATION §7, EXP-12): the result file of a carrier portal is matched
 * by our order reference. A row becomes a SUCCEEDED submission (source MANUAL_IMPORT) only for an item that
 * is APPROVED in the effective decision and not yet submitted; the DB-4/DB-6 trigger checks it again.
 * Every other row is listed for review, never applied. The file and its checksum are kept; all is audited.
 */
@Injectable()
export class ImportCarrierResults {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly gate: SubmissionGate,
    private readonly results: CarrierResultRepository,
    private readonly imports: ResultImportRepository,
    private readonly files: FileStore,
    private readonly audit: AuditLog,
    private readonly outbox: Outbox,
    private readonly block: ImportBlockRepository,
  ) {}

  async execute(auth: AuthContext, versionId: string, p: { carrierCode: string; filename: string; csv: string }): Promise<ResultImportView> {
    if (!auth.permissions.has('shipments.dispatch')) throw forbidden();
    // O-36: an operator is refused before anything is read or written, whatever the scope delegated to it.
    if (auth.actor.kind === 'operator') return this.refuse(auth, versionId, 'OPERATOR_NOT_ALLOWED', null);
    let parsed: ReturnType<typeof parseResultCsv>;
    try {
      parsed = parseResultCsv(p.csv);
    } catch (e) {
      if (e instanceof ResultFileError) throw invalid(e.code, { missing: e.missing });
      throw e;
    }
    const bytes = Buffer.from(p.csv, 'utf8');
    const sha = createHash('sha256').update(bytes).digest('hex');
    const out = await this.tx.inTenant(auth, async (t): Promise<{ view: ResultImportView } | { refused: ImportRefusal; assignmentId: string | null }> => {
      // O-42: first statement. A grant, re-grant or revocation of this shop waits for the import, or the import waits
      // for it and then sees it; never both. The 0045 trigger on carrier_result_imports re-checks under the same lock.
      await this.block.lockAuthorizationsShared(t, auth.tenantId);
      // O-39: a member who is also an assigned operator of this shop (same users.id) is refused as an operator.
      const assignment = await this.block.activeOperatorAssignment(t, auth.userId);
      if (assignment) return { refused: 'OPERATOR_NOT_ALLOWED', assignmentId: assignment };
      // O-40: while the shop has an effective shipments.dispatch delegation, nobody imports (another account of an
      // operator cannot be told apart, so every other account is refused).
      if (await this.block.effectiveDispatchAuthorization(t)) return { refused: 'IDENTITY_UNVERIFIED', assignmentId: null };
      const state = await this.gate.versionState(t, versionId);
      if (!state) throw notFound();
      // The same file first: the most precise answer, whatever the version became since.
      if (await this.imports.fileSeen(t, versionId, sha)) throw conflict('FILE_ALREADY_IMPORTED');
      if (!state.isCurrent) throw conflict('VERSION_NOT_CURRENT');
      if (!state.effective || !state.decisionId) throw conflict('NOT_APPROVED');
      if (!IMPORTABLE.has(state.status)) throw conflict('VERSION_NOT_IMPORTABLE', { status: state.status });
      // R-13 (11.B.4): no portal results into an API version. Nothing while R-13 is off.
      const channel = await this.gate.importRefusedByChannel(t, versionId);
      if (channel) throw conflict(channel);

      const targets = await this.gate.importTargets(t, versionId, state.decisionId);
      const done = new Set((await this.results.listForVersion(t, versionId)).map((r) => r.exportItemId));
      const seenRefs = new Set<string>();
      const seenWaybills = new Set<string>();
      const rows: Omit<ResultImportRow, 'id' | 'resultId'>[] = parsed.invalid.map((r) => ({ lineNo: r.lineNo, orderRef: r.orderRef, waybill: r.waybill, codReported: null, outcome: 'INVALID_ROW' as const, detail: r.reason, approvalItemId: null }));
      const matches: { row: (typeof parsed.rows)[number]; target: NonNullable<ReturnType<typeof targets.get>> }[] = [];
      const liveElsewhere: { lineNo: number; approvalItemId: string | null; liveResultId: string; liveSource: string; liveStatus: string }[] = [];
      for (const r of parsed.rows) {
        const ref = r.orderRef.toUpperCase();
        const target = targets.get(ref);
        // ADR-016 D2.2, PC-2: the order already has a live submission through another export item (an API dispatch or
        // an import of another version). The row is not recorded; it is listed for review with the reason, and audited.
        const live = target && target.outcome === 'APPROVED' && !seenRefs.has(ref) && !done.has(target.exportItemId) ? await this.results.liveForOrder(t, target.orderId, target.exportItemId) : undefined;
        if (live && target) {
          seenRefs.add(ref);
          liveElsewhere.push({ lineNo: r.lineNo, approvalItemId: target.approvalItemId, liveResultId: live.id, liveSource: live.source, liveStatus: live.status });
          const detail = `ORDER_ALREADY_SUBMITTED: the order has a live ${live.source} submission (${live.status}) through another export item`;
          rows.push({ lineNo: r.lineNo, orderRef: r.orderRef, waybill: r.waybill, codReported: r.codReported, outcome: 'ALREADY_SUBMITTED', detail, approvalItemId: target.approvalItemId });
          continue;
        }
        const outcome: ImportOutcome = !target
          ? 'UNKNOWN_ORDER_REF'
          : seenRefs.has(ref)
            ? 'DUPLICATE_IN_FILE'
            : target.outcome !== 'APPROVED'
              ? 'NOT_APPROVED'
              : done.has(target.exportItemId)
                ? 'ALREADY_SUBMITTED'
                : seenWaybills.has(r.waybill) || (await this.results.waybillInUse(t, p.carrierCode, r.waybill))
                  ? 'WAYBILL_IN_USE'
                  : 'MATCHED';
        seenRefs.add(ref);
        if (outcome === 'MATCHED' && target) {
          seenWaybills.add(r.waybill);
          matches.push({ row: r, target });
        } else rows.push({ lineNo: r.lineNo, orderRef: r.orderRef, waybill: r.waybill, codReported: r.codReported, outcome, detail: null, approvalItemId: target?.approvalItemId ?? null });
      }

      // Matched rows submit the version (SUBMITTING → SUBMITTED / PARTIALLY_SUBMITTED); nothing changes otherwise.
      const created: { resultId: string; row: (typeof matches)[number] }[] = [];
      if (matches.length > 0) {
        const begun = await this.gate.beginSubmission(t, { tenantId: auth.tenantId, userId: auth.userId }, versionId, state.status === 'PARTIALLY_SUBMITTED' ? 'RETRY_FAILED' : 'INITIAL');
        if (!begun.ok) throw conflict(begun.refusal);
        // Again under the version lock taken by beginSubmission: a dispatch may have claimed API since the first check.
        const claimed = await this.gate.importRefusedByChannel(t, versionId, true);
        if (claimed) throw conflict(claimed);
        for (const m of matches) {
          const codAccepted = m.row.codReported ?? m.target.finalCod;
          const resultId = await this.results.insertImported(t, {
            tenantId: auth.tenantId,
            approvalItemId: m.target.approvalItemId!,
            decisionId: begun.decisionId,
            versionId,
            exportItemId: m.target.exportItemId,
            orderId: m.target.orderId,
            carrierCode: p.carrierCode,
            clientOrderCode: clientOrderCode(auth.tenantId, m.target.exportItemId),
            codSent: m.target.finalCod,
            waybill: m.row.waybill,
            codAccepted,
            exceptionCode: codAccepted === m.target.finalCod ? null : 'CARRIER_COD_MISMATCH',
            isSimulated: state.isSimulated,
            createdBy: auth.userId,
          });
          created.push({ resultId, row: m });
        }
        const ok = new Set((await this.results.listForVersion(t, versionId)).filter((r) => r.status === 'SUCCEEDED').map((r) => r.approvalItemId));
        const all = begun.approvedItemIds.every((id) => ok.has(id));
        await this.gate.finishSubmission(t, { tenantId: auth.tenantId, userId: auth.userId }, versionId, all ? 'SUBMITTED' : 'PARTIALLY_SUBMITTED', `${created.length} waybill(s) imported from ${p.carrierCode} portal results`);
      }

      const key = `t/${auth.tenantId}/carrier-results/${versionId}/${sha}.csv`;
      await this.files.put(t, auth.tenantId, key, bytes);
      const importId = await this.imports.insert(t, {
        tenantId: auth.tenantId,
        versionId,
        carrierCode: p.carrierCode,
        filename: p.filename,
        fileSha256: sha,
        storageKey: key,
        uploadedBy: auth.userId,
        rows: [
          ...rows.map((r) => ({ ...r, resultId: null })),
          ...created.map((c) => ({ lineNo: c.row.row.lineNo, orderRef: c.row.row.orderRef, waybill: c.row.row.waybill, codReported: c.row.row.codReported, outcome: 'MATCHED' as const, detail: null, approvalItemId: c.row.target.approvalItemId, resultId: c.resultId })),
        ],
      });
      for (const c of created) {
        await this.outbox.enqueue(t, auth.tenantId, 'carrier.item_succeeded', { resultId: c.resultId, versionId, exportItemId: c.row.target.exportItemId, status: 'SUCCEEDED' });
        if ((c.row.row.codReported ?? c.row.target.finalCod) !== c.row.target.finalCod)
          await this.outbox.enqueue(t, auth.tenantId, 'carrier.cod_mismatch', { resultId: c.resultId, versionId, codSent: c.row.target.finalCod, codAccepted: c.row.row.codReported });
      }
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'shipping.results_imported',
        entityType: 'carrier_result_import',
        entityId: importId,
        data: { versionId, carrierCode: p.carrierCode, filename: p.filename, sha256: sha, matched: created.length, review: rows.length, orderAlreadySubmitted: liveElsewhere.length },
      });
      // Each row refused because its order is already submitted elsewhere is audited on its own (ADR-016 PC-2, Q3).
      for (const x of liveElsewhere) {
        await this.audit.record(t, {
          tenantId: auth.tenantId,
          actorUserId: auth.userId,
          action: 'shipping.import_row_refused',
          entityType: 'carrier_result_import',
          entityId: importId,
          data: { versionId, reason: 'ORDER_ALREADY_SUBMITTED', lineNo: x.lineNo, approvalItemId: x.approvalItemId, liveResultId: x.liveResultId, liveSource: x.liveSource, liveStatus: x.liveStatus },
        });
      }
      const view = await this.imports.get(t, importId);
      if (!view) throw notFound();
      return { view };
    }).catch((e: unknown) => {
      // A submission of the same order committed between the check above and the insert: the index refused it and
      // the whole import rolled back (nothing recorded). Importing the file again lists that row for review.
      if (e instanceof OrderAlreadySubmittedError) throw conflict('ORDER_ALREADY_SUBMITTED', { orderId: e.orderId });
      throw e;
    });
    if ('refused' in out) return this.refuse(auth, versionId, out.refused, out.assignmentId);
    return out.view;
  }

  /** O-36: the refusal is audited in its own transaction (the import's transaction wrote nothing), then thrown. */
  private async refuse(auth: AuthContext, versionId: string, reason: ImportRefusal, assignmentId: string | null): Promise<never> {
    await this.tx.inTenant(auth, (t) =>
      this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'carrier.import_refused',
        entityType: 'export_version',
        entityId: versionId,
        data: { reason, actorKind: auth.actor.kind, assignmentId: assignmentId ?? (auth.actor.kind === 'operator' ? auth.actor.assignmentId : null) },
      }),
    );
    throw forbidden(reason);
  }
}

type ImportRefusal = 'OPERATOR_NOT_ALLOWED' | 'IDENTITY_UNVERIFIED';

@Injectable()
export class ListResultImports {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly gate: SubmissionGate,
    private readonly imports: ResultImportRepository,
  ) {}

  execute(auth: AuthContext, versionId: string): Promise<ResultImportView[]> {
    return this.tx.inTenant(auth, async (t) => {
      if (!(await this.gate.versionExists(t, versionId))) throw notFound();
      return this.imports.ofVersion(t, versionId);
    });
  }
}
