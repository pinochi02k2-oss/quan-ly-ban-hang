/** The counts of the `worker.health` line (ADR-022 WO-1): for all shops together, never a shop id. */
export interface WorkerHealth {
  deadEvents: number;
  /** `processing` past the lease. A running relay claims such a row within about a second, so this shows a relay that is down. */
  stuckEvents: number;
  /** `processing` and claimed more than once: published again and again without effect, or a normal retry for a short time. */
  reclaimedEvents: number;
  /** Age of the oldest waiting event; a replayed one counts from its replay. 0 when nothing waits. */
  oldestWaitingSeconds: number;
  /** UNKNOWN carrier rows whose lookup is more than five minutes late, or that have no lookup time. */
  lookupsLate: number;
  unknownOver1h: number;
  unknownOver25h: number;
  /** REQUESTING carrier rows whose lease has expired: no scheduled job picks them up. */
  requestingExpired: number;
}
