import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner, type Tx } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { FileStore } from '../../exports/application/ports';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { ImportWarnings } from '../../operations/application/import-warning';
import { Outbox } from '../../outbox/application/outbox.port';
import { clientOrderCode } from '../domain/carrier';
import { parseResultCsv, ResultFileError } from '../domain/result-import';
import { CarrierResultRepository, ChangeRequestOpenError, OrderAlreadySubmittedError, OrderHoldOpenError } from './ports';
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
    private readonly warnings: ImportWarnings,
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
      // R-13 on (11.B.7, founder decision Q1): only a FILE_B version receives portal results, and only through the
      // completion path of its placeholders. A version with no channel must be started as File B first (step-up, SoD).
      if (this.gate.r13On) {
        if (state.channel === 'API') throw conflict('VERSION_CHANNEL_API');
        if (state.channel !== 'FILE_B') throw conflict('VERSION_CHANNEL_NOT_FILE_B');
        return { view: await this.completeFileB(t, auth, versionId, p, parsed, sha, bytes) };
      }
      if (!state.isCurrent) throw conflict('VERSION_NOT_CURRENT');
      if (!state.effective || !state.decisionId) throw conflict('NOT_APPROVED');
      if (!IMPORTABLE.has(state.status)) throw conflict('VERSION_NOT_IMPORTABLE', { status: state.status });
      // R-13 (11.B.4): no portal results into an API version. Since 11.B.7 this path runs only while R-13 is off, so these
      // channel checks answer nothing today; they stay as a second guard if the order of the checks above changes.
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
        // ADR-016 K-2 (0055): an order whose late waybill was kept is carrier-locked too; listed the same way.
        const adopted = !live && target && target.outcome === 'APPROVED' && !seenRefs.has(ref) && !done.has(target.exportItemId) ? await this.results.adoptionOfOrder(t, target.orderId) : undefined;
        if (adopted && target) {
          seenRefs.add(ref);
          liveElsewhere.push({ lineNo: r.lineNo, approvalItemId: target.approvalItemId, liveResultId: adopted.id, liveSource: 'LATE_WAYBILL_ADOPTION', liveStatus: 'ADOPTED' });
          rows.push({ lineNo: r.lineNo, orderRef: r.orderRef, waybill: r.waybill, codReported: r.codReported, outcome: 'ALREADY_SUBMITTED', detail: 'ORDER_ALREADY_SUBMITTED: the late waybill of the order was kept (adoption)', approvalItemId: target.approvalItemId });
          continue;
        }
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
        // R-05: a new row takes a share lock on its order (foreign key), so the rows go in by ascending order id, not in file order.
        matches.sort((a, b) => (a.target.orderId < b.target.orderId ? -1 : 1));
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
      // The hold of an order is OPEN (12c, HD-3): the whole import rolled back; resolve the hold, then import again.
      if (e instanceof OrderHoldOpenError) throw conflict('ORDER_HOLD_OPEN', { orderId: e.orderId });
      if (e instanceof ChangeRequestOpenError) throw conflict('CHANGE_REQUEST_OPEN', { orderId: e.orderId }); // 11.E-B8, likewise
      throw e;
    });
    if ('refused' in out) return this.refuse(auth, versionId, out.refused, out.assignmentId);
    return out.view;
  }

  /**
   * The completion path of a FILE_B version (ADR-016 §3.3 O-11, V-1, W-2; OD-7 option A; 11.B.7). It does not depend on
   * the version still being current or its approval effective: a late result completes its placeholder whatever the
   * version became, and the version's status and approval are not restored. Each line completes the existing
   * MANUAL_SUBMITTING placeholder of its item (by our order reference, with an unused waybill), once; no row is ever
   * created. Every other line is listed for review. Placeholders not in the file stay MANUAL_SUBMITTING (absence is
   * never ABSENT). Lock order: the shop's authorization lock (taken by the caller), the version row, the placeholders
   * by id, the audit last. The import is written before the rows it completes (0047 requires it).
   */
  private async completeFileB(t: Tx, auth: AuthContext, versionId: string, p: { carrierCode: string; filename: string }, parsed: ReturnType<typeof parseResultCsv>, sha: string, bytes: Buffer): Promise<ResultImportView> {
    const state = await this.gate.versionState(t, versionId, true);
    if (!state) throw notFound();
    // Again under the version lock: an identical file committed by a concurrent import meanwhile is a 409, not a 500.
    if (await this.imports.fileSeen(t, versionId, sha)) throw conflict('FILE_ALREADY_IMPORTED');
    const placeholders = await this.results.placeholdersForVersion(t, versionId);
    const all = await this.results.listForVersion(t, versionId);
    // The waybills belong to one carrier: the one the File B start named (every row of the version carries it).
    const expected = all[0]?.carrierCode;
    if (expected && expected !== p.carrierCode) throw conflict('CARRIER_CODE_MISMATCH', { expected });
    const byItem = new Map(placeholders.map((r) => [r.exportItemId, r]));
    const targets = await this.gate.importTargets(t, versionId, null);
    const done = new Set(all.filter((r) => r.status === 'SUCCEEDED').map((r) => r.exportItemId));
    const seenRefs = new Set<string>();
    const seenWaybills = new Set<string>();
    const rows: Omit<ResultImportRow, 'id'>[] = parsed.invalid.map((r) => ({ lineNo: r.lineNo, orderRef: r.orderRef, waybill: r.waybill, codReported: null, outcome: 'INVALID_ROW' as const, detail: r.reason, approvalItemId: null, resultId: null }));
    const matches: { lineNo: number; waybill: string; codReported: string | null; placeholder: (typeof placeholders)[number] }[] = [];
    for (const r of parsed.rows) {
      const ref = r.orderRef.toUpperCase();
      const target = targets.get(ref);
      const placeholder = target ? byItem.get(target.exportItemId) : undefined;
      const outcome: ImportOutcome = !target
        ? 'UNKNOWN_ORDER_REF'
        : seenRefs.has(ref)
          ? 'DUPLICATE_IN_FILE'
          : !placeholder
            ? done.has(target.exportItemId)
              ? 'ALREADY_SUBMITTED'
              : 'NOT_APPROVED' // an item without a placeholder was not approved when File B started (OD-7 (3))
            : seenWaybills.has(r.waybill) || (await this.results.waybillInUse(t, p.carrierCode, r.waybill))
              ? 'WAYBILL_IN_USE'
              : 'MATCHED';
      seenRefs.add(ref);
      if (outcome === 'MATCHED' && placeholder) {
        seenWaybills.add(r.waybill);
        matches.push({ lineNo: r.lineNo, waybill: r.waybill, codReported: r.codReported, placeholder });
        rows.push({ lineNo: r.lineNo, orderRef: r.orderRef, waybill: r.waybill, codReported: r.codReported, outcome, detail: null, approvalItemId: placeholder.approvalItemId, resultId: placeholder.id });
      } else rows.push({ lineNo: r.lineNo, orderRef: r.orderRef, waybill: r.waybill, codReported: r.codReported, outcome, detail: null, approvalItemId: placeholder?.approvalItemId ?? target?.approvalItemId ?? null, resultId: null });
    }

    const key = `t/${auth.tenantId}/carrier-results/${versionId}/${sha}.csv`;
    await this.files.put(t, auth.tenantId, key, bytes);
    const importId = await this.imports.insert(t, { tenantId: auth.tenantId, versionId, carrierCode: p.carrierCode, filename: p.filename, fileSha256: sha, storageKey: key, uploadedBy: auth.userId, rows });
    const late = !(state.isCurrent && state.effective);
    for (const m of matches) {
      const codAccepted = m.codReported ?? m.placeholder.codSent;
      const mismatch = codAccepted !== m.placeholder.codSent;
      if (!(await this.results.completePlaceholder(t, m.placeholder.id, { waybill: m.waybill, codAccepted, exceptionCode: mismatch ? 'CARRIER_COD_MISMATCH' : null, importId }))) throw new Error(`placeholder ${m.placeholder.id} changed under its lock`);
      // late: the consumer also runs the post-submission COD check once the shipment exists (OD-7 (5), O-07).
      await this.outbox.enqueue(t, auth.tenantId, 'carrier.item_succeeded', { resultId: m.placeholder.id, versionId, exportItemId: m.placeholder.exportItemId, status: 'SUCCEEDED', orderId: m.placeholder.orderId, late });
      if (mismatch) await this.outbox.enqueue(t, auth.tenantId, 'carrier.cod_mismatch', { resultId: m.placeholder.id, versionId, codSent: m.placeholder.codSent, codAccepted: m.codReported });
    }
    const waiting = placeholders.length - matches.length;
    // Founder decision 11.B.7 Q2 (NR-4: no new status): the current version is SUBMITTED once no placeholder is left;
    // otherwise it stays SUBMITTING. A STALE or SUPERSEDED version keeps its status (OD-7 (4)).
    if (state.isCurrent && state.status === 'SUBMITTING' && waiting === 0 && matches.length > 0)
      await this.gate.finishSubmission(t, { tenantId: auth.tenantId, userId: auth.userId }, versionId, 'SUBMITTED', `${matches.length} File B placeholder(s) completed from ${p.carrierCode} portal results`);
    await this.warnings.endIfOver(t, auth, 'ROWS_OR_BLOCK');
    await this.audit.record(t, {
      tenantId: auth.tenantId,
      actorUserId: auth.userId,
      action: 'shipping.results_imported',
      entityType: 'carrier_result_import',
      entityId: importId,
      data: { versionId, carrierCode: p.carrierCode, filename: p.filename, sha256: sha, path: 'FILE_B_COMPLETION', matched: matches.length, review: rows.length - matches.length, stillWaiting: waiting, approvalEffective: !late, versionStatus: state.status },
    });
    const view = await this.imports.get(t, importId);
    if (!view) throw notFound();
    return view;
  }

  /** O-36: the refusal is audited in its own transaction (the import's transaction wrote nothing), then thrown. */
  private async refuse(auth: AuthContext, versionId: string, reason: ImportRefusal, assignmentId: string | null): Promise<never> {
    await this.tx.inTenant(auth, async (t) => {
      if (reason === 'IDENTITY_UNVERIFIED') {
        // OD-8: whoever can lift the block is told that rows wait. Under the lock again, because it may have been lifted meanwhile.
        await this.block.lockAuthorizationsShared(t, auth.tenantId);
        await this.warnings.open(t, auth, 'IMPORT_REFUSED');
      }
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'carrier.import_refused',
        entityType: 'export_version',
        entityId: versionId,
        data: { reason, actorKind: auth.actor.kind, assignmentId: assignmentId ?? (auth.actor.kind === 'operator' ? auth.actor.assignmentId : null) },
      });
    });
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
