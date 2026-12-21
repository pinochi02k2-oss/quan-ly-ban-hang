import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import type { AuthContext } from '../../../shared/domain/auth-context';
import { Money } from '../../../shared/domain/money';
import { conflict, forbidden, invalid, notFound } from '../../../shared/application/errors';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { FileStore } from '../../exports/application/ports';
import { compareCod, parseRemittanceCsv, RemittanceFileError } from '../domain/remittance';
import { RemittanceRepository, type OutstandingCod, type RemittanceLine, type RemittanceRun } from './remittance-ports';
import { ShipmentRepository } from './shipment-ports';

/**
 * Carrier COD remittance reconciliation (FR-CAR "COD remittance import"; Q-F3). Each line is matched by
 * waybill to a DELIVERED shipment of that carrier, and the COD collected is compared with the shipment's COD:
 * MATCHED / SHORT / OVER. Fees are recorded apart and never enter the comparison. A difference opens a
 * COD_REMITTANCE_DIFFERENCE exception on the shipment. A shipment is settled once. The order ledger is not
 * changed here. The statement file and its checksum are kept; the import is audited.
 */
@Injectable()
export class ImportCodRemittance {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly remittances: RemittanceRepository,
    private readonly shipments: ShipmentRepository,
    private readonly files: FileStore,
    private readonly audit: AuditLog,
  ) {}

  execute(auth: AuthContext, p: { carrierCode: string; filename: string; csv: string }): Promise<RemittanceRun & { lines: RemittanceLine[] }> {
    if (!auth.permissions.has('reconciliation.manage')) throw forbidden();
    let parsed: ReturnType<typeof parseRemittanceCsv>;
    try {
      parsed = parseRemittanceCsv(p.csv);
    } catch (e) {
      if (e instanceof RemittanceFileError) throw invalid(e.code, { missing: e.missing });
      throw e;
    }
    const bytes = Buffer.from(p.csv, 'utf8');
    const sha = createHash('sha256').update(bytes).digest('hex');
    return this.tx.inTenant(auth, async (t) => {
      if (await this.remittances.fileSeen(t, sha)) throw conflict('FILE_ALREADY_IMPORTED');
      const lines: Omit<RemittanceLine, 'id'>[] = parsed.invalid.map((r) => ({ lineNo: r.lineNo, waybill: r.waybill, shipmentId: null, expectedCod: null, collected: null, fee: null, difference: null, outcome: 'INVALID_ROW' as const, detail: r.reason }));
      const seen = new Set<string>();
      const differences: { shipmentId: string; expected: string; collected: string; difference: string; lineNo: number }[] = [];
      for (const r of parsed.rows) {
        const base = { lineNo: r.lineNo, waybill: r.waybill, collected: r.collected, fee: r.fee };
        const s = await this.shipments.byWaybill(t, p.carrierCode, r.waybill);
        if (seen.has(r.waybill)) lines.push({ ...base, shipmentId: null, expectedCod: null, difference: null, outcome: 'DUPLICATE_IN_FILE', detail: null });
        else if (!s) lines.push({ ...base, shipmentId: null, expectedCod: null, difference: null, outcome: 'UNKNOWN_WAYBILL', detail: null });
        // ADR-016 K-7: a secondary waybill of an order whose late waybill was kept is marked for review, never settled.
        else if (s.secondary) lines.push({ ...base, shipmentId: s.id, expectedCod: null, difference: null, outcome: 'NOT_PRIMARY', detail: 'secondary waybill of an order whose late waybill was kept' });
        else if (await this.remittances.alreadyRemitted(t, s.id)) lines.push({ ...base, shipmentId: null, expectedCod: s.codAmount, difference: null, outcome: 'ALREADY_REMITTED', detail: null });
        else if (s.status !== 'DELIVERED') lines.push({ ...base, shipmentId: null, expectedCod: s.codAmount, difference: null, outcome: 'NOT_DELIVERED', detail: `shipment is ${s.status}` });
        else {
          const c = compareCod(s.codAmount, r.collected);
          lines.push({ ...base, shipmentId: s.id, expectedCod: s.codAmount, difference: c.difference, outcome: c.outcome, detail: null });
          if (c.outcome !== 'MATCHED') differences.push({ shipmentId: s.id, expected: s.codAmount, collected: r.collected, difference: c.difference, lineNo: r.lineNo });
        }
        seen.add(r.waybill);
      }
      const sum = (f: (l: (typeof parsed.rows)[number]) => string) => Money.sum(parsed.rows.map((r) => Money.parse(f(r))));
      const collected = sum((r) => r.collected);
      const fees = sum((r) => r.fee);
      const matched = lines.filter((l) => l.outcome === 'MATCHED').length;
      const diff = lines.filter((l) => l.outcome === 'SHORT' || l.outcome === 'OVER').length;
      const key = `t/${auth.tenantId}/cod-remittances/${sha}.csv`;
      await this.files.put(t, auth.tenantId, key, bytes);
      const id = await this.remittances.insert(t, {
        tenantId: auth.tenantId,
        carrierCode: p.carrierCode,
        filename: p.filename,
        fileSha256: sha,
        storageKey: key,
        lineCount: lines.length,
        matchedCount: matched,
        differenceCount: diff,
        reviewCount: lines.length - matched - diff,
        totalCollected: collected.toString(),
        totalFees: fees.toString(),
        totalNet: collected.subtract(fees).toString(),
        uploadedBy: auth.userId,
        lines,
      });
      for (const d of differences) {
        await this.shipments.openException(t, {
          tenantId: auth.tenantId,
          shipmentId: d.shipmentId,
          kind: 'COD_REMITTANCE_DIFFERENCE',
          detail: { remittanceId: id, lineNo: d.lineNo, expectedCod: d.expected, collected: d.collected, difference: d.difference },
          dedupeKey: `REMIT:${id}`,
        });
      }
      await this.audit.record(t, {
        tenantId: auth.tenantId,
        actorUserId: auth.userId,
        action: 'shipping.cod_remittance_imported',
        entityType: 'cod_remittance',
        entityId: id,
        data: { carrierCode: p.carrierCode, filename: p.filename, sha256: sha, lines: lines.length, matched, differences: diff, totalCollected: collected.toString(), totalFees: fees.toString() },
      });
      const run = await this.remittances.get(t, id);
      if (!run) throw notFound();
      return run;
    });
  }
}

@Injectable()
export class ReadRemittances {
  constructor(
    private readonly tx: TransactionRunner,
    private readonly remittances: RemittanceRepository,
  ) {}

  list(auth: AuthContext): Promise<RemittanceRun[]> {
    return this.tx.inTenant(auth, (t) => this.remittances.list(t, 100));
  }

  one(auth: AuthContext, id: string): Promise<RemittanceRun & { lines: RemittanceLine[] }> {
    return this.tx.inTenant(auth, async (t) => {
      const r = await this.remittances.get(t, id);
      if (!r) throw notFound();
      return r;
    });
  }

  /** MISSING: delivered shipments with COD whose money the carrier has not remitted yet. */
  outstanding(auth: AuthContext, carrierCode: string | null): Promise<OutstandingCod[]> {
    return this.tx.inTenant(auth, (t) => this.remittances.outstanding(t, carrierCode, 500));
  }
}
