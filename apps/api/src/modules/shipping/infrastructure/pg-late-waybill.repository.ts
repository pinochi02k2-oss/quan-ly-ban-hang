import { Injectable } from '@nestjs/common';
import { z } from 'zod';
import type { Tx } from '../../../shared/application/transaction';
import { queryOne } from '../../../shared/infrastructure/db/sql';
import { AdoptionRefusedByDatabase, LateWaybillRepository, type NewAdoption } from '../application/late-waybill-ports';

const RULES = ['K-3', 'K-4.1', 'K-4.2', 'K-4.3', 'K-4.4', 'K-4.5', 'K-4.6'] as const;

/** A refusal of the 0055 insert guard (its message starts with the rule) or of the one-adoption-per-order key (K-4.7). */
function refusalOf(err: unknown): AdoptionRefusedByDatabase | undefined {
  if (typeof err !== 'object' || err === null || !('code' in err)) return undefined;
  const e = err as { code: string; message?: string; constraint?: string };
  if (e.code === '23505' && e.constraint === 'late_waybill_adoptions_tenant_id_order_id_key') return new AdoptionRefusedByDatabase('K-4.7');
  const rule = e.code === '23000' ? RULES.find((r) => e.message?.startsWith(`${r}:`)) : undefined;
  return rule ? new AdoptionRefusedByDatabase(rule) : undefined;
}

@Injectable()
export class PgLateWaybillRepository extends LateWaybillRepository {
  async reportedInCase(tx: Tx, holdId: string, caseNo: number, w: { carrierCode: string; waybill: string }): Promise<boolean> {
    const r = await queryOne(
      tx,
      z.object({ ok: z.boolean() }),
      `SELECT EXISTS (SELECT 1 FROM order_hold_events e WHERE e.hold_id = $1 AND e.case_no = $2 AND e.kind <> 'RESOLVED'
                        AND e.detail -> 'reported' ->> 'carrierCode' = $3 AND e.detail -> 'reported' ->> 'waybill' = $4) AS ok`,
      [holdId, caseNo, w.carrierCode, w.waybill],
    );
    return r?.ok ?? false;
  }

  async insert(tx: Tx, a: NewAdoption): Promise<string> {
    const r = await this.guarded(() => queryOne(
      tx,
      z.object({ id: z.string() }),
      `INSERT INTO late_waybill_adoptions (tenant_id, order_id, hold_id, case_no, resolved_event_id, source_result_id, source_attempts, source_last_sent_at,
                                           source_uncertain_at, source_absence_verified_at, version_id, export_item_id, shipping_account_id, carrier_code, waybill,
                                           cod_sent, cod_accepted, cod_accepted_source, live_final_cod, payment_review_required, cod_change_acknowledged,
                                           evidence_grade, evidence_storage_key, evidence_sha256, attested_cancelled, reason, resolved_by, is_simulated)
       VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16::numeric, $17::numeric, $18, $19::numeric, $20, $21, $22, $23, $24, $25::jsonb, $26, $27, $28)
       RETURNING id`,
      [
        a.tenantId, a.orderId, a.holdId, a.caseNo, a.resolvedEventId, a.sourceResultId, a.sourceAttempts, a.sourceLastSentAt,
        a.sourceUncertainAt, a.sourceAbsenceVerifiedAt, a.versionId, a.exportItemId, a.shippingAccountId, a.carrierCode, a.waybill,
        a.codSent, a.codAccepted, a.codAcceptedSource, a.liveFinalCod, a.paymentReviewRequired, a.codChangeAcknowledged,
        a.evidenceGrade, a.evidenceStorageKey, a.evidenceSha256, JSON.stringify(a.attestedCancelled), a.reason, a.resolvedBy, a.isSimulated,
      ],
    ));
    if (!r) throw new Error('adoption insert returned no id');
    return r.id;
  }

  private async guarded<T>(work: () => Promise<T>): Promise<T> {
    try {
      return await work();
    } catch (err) {
      throw refusalOf(err) ?? err;
    }
  }
}
