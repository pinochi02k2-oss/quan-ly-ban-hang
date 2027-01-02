import { Injectable, Logger } from '@nestjs/common';
import { Clock } from '../../../shared/application/clock';
import { TransactionRunner } from '../../../shared/application/transaction';
import { AuditLog } from '../../audit/application/audit-log.port';
import { SubmissionGate } from '../../exports/application/submission-gate';
import { LOOKUP_LEASE_MS } from '../domain/lookup-schedule';
import { CarrierResultRepository } from './ports';
import { SubmitApprovedItem, type Actor } from './submit-approved-item';

/** At most this many rows per run and shop; the rest wait for the next run (every 30 s). */
export const LOOKUPS_PER_RUN = 50;

/** Class and code of an error, never its message: that can quote the values of a row (ADR-022 WO-1). */
const failureOf = (e: unknown): string => (e instanceof Error ? [e.name, 'code' in e && typeof e.code === 'string' ? e.code : ''].filter(Boolean).join(' ') : 'not an Error');

export interface LookupRun {
  claimed: number;
  outcomes: Record<string, number>;
  versionsSubmitted: number;
}

/**
 * The scheduled lookups of one shop (ADR-016 §3.3 "Lookup schedule", N-3, NR-1, NR-2, NR-4, OD-1, OD-2, OD-5; Phase 11
 * step 11.B.8b). Claims the UNKNOWN rows whose next lookup is due (SKIP LOCKED + a lease of 2 minutes, so two runs, or
 * a run and a dispatch, never look the same row up at once), looks each up through `SubmitApprovedItem.lookupDue`
 * (only a lookup, never a send), and turns a PARTIALLY_SUBMITTED version into SUBMITTED when the last unknown item of
 * it was found (OD-5). Run by the `carrier.lookups_due` topic or by `npm run carrier:lookups` from a cron (founder
 * decision 11.B.8b Q4: no scheduler is built here).
 */
@Injectable()
export class RunDueLookups {
  private readonly log = new Logger(RunDueLookups.name);

  constructor(
    private readonly tx: TransactionRunner,
    private readonly results: CarrierResultRepository,
    private readonly submit: SubmitApprovedItem,
    private readonly gate: SubmissionGate,
    private readonly audit: AuditLog,
    private readonly clock: Clock,
  ) {}

  async execute(actor: Actor): Promise<LookupRun> {
    const now = this.clock.now();
    // The lease end is also this run's token: lookupDue acts only on a row still claimed by it.
    const claim = new Date(now + LOOKUP_LEASE_MS);
    const ids = await this.tx.inTenant(actor, (t) => this.results.claimDueLookups(t, new Date(now), claim, LOOKUPS_PER_RUN));
    const outcomes: Record<string, number> = {};
    const found = new Set<string>();
    for (const id of ids) {
      let key: string;
      try {
        const r = await this.submit.lookupDue(actor, id, claim);
        key = r?.outcome ?? 'SKIPPED';
        if (r?.outcome === 'SUCCEEDED') found.add(r.versionId);
      } catch (e) {
        // One failing row never stops the others: it is released and waits (it is not retried first on every run), and past
        // its 24 hours it becomes a case for a person (13.F). If this fails too, that is logged as well and the claim lapses.
        this.log.error(`lookup of carrier row ${id} failed: ${failureOf(e)}`);
        key = (await this.submit.lookupFailed(actor, id, claim).catch((e2: unknown) => this.stillClaimed(id, e2)))?.outcome ?? 'ERROR';
      }
      outcomes[key] = (outcomes[key] ?? 0) + 1;
    }
    let versionsSubmitted = 0;
    for (const versionId of found) {
      const done = await this.tx.inTenant(actor, async (t) => {
        const succeeded = new Set((await this.results.listForVersion(t, versionId)).filter((r) => r.status === 'SUCCEEDED').map((r) => r.approvalItemId));
        if (!(await this.gate.completeIfAllSucceeded(t, actor, versionId, succeeded))) return false;
        await this.audit.record(t, { tenantId: actor.tenantId, actorUserId: actor.userId, action: 'shipping.version_completed', entityType: 'export_version', entityId: versionId, data: { by: 'SCHEDULED_LOOKUP' } });
        return true;
      });
      if (done) versionsSubmitted++;
    }
    return { claimed: ids.length, outcomes, versionsSubmitted };
  }

  /** Neither looked up nor put off: without a line of its own, nobody would see why such a row comes back in every run. */
  private stillClaimed(id: string, e: unknown): null {
    this.log.error(`carrier row ${id} could not be put off: ${failureOf(e)}`);
    return null;
  }
}
