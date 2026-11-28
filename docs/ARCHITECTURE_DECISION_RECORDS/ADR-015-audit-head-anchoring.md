# ADR-015 — Audit head anchoring in a write-once store

**Status:** Proposed · 2026-11-28 · Phase 10.7. Presented with the Phase 10 report for the founder's acceptance.

## Context
- Every shop's audit log is a hash chain (Phase 0). `audit_verify_chain` recomputes it. Triggers refuse UPDATE, DELETE and TRUNCATE, even for the admin connection.
- A database superuser can still switch the triggers off (`session_replication_role = replica`). That superuser can do two things the recomputation cannot see:
  - **rewrite consistently:** edit an event, then recompute every later `prev_hash` and `hash`;
  - **cut the tail:** delete the newest events.
- PROJECT_STATUS listed both as a known limitation, and SECURITY_AND_PRIVACY §3.5 planned anchoring to external write-once storage.
- The hosting, and so the real write-once store, is not chosen yet.

## Decision
1. **Anchor:**
   - an anchor is `(tenant, seq, hash, anchoredAt)` of a shop's audit head, written to a store outside the database;
   - the store is **write-once**: the same anchor again is a no-op, another hash at the same position is refused (`AnchorConflictError`).
2. **Port** `AuditAnchorStore` (`put`, `list`), with two bindings:
   - **simulated** (`worm-sim`, ADR-010): one read-only file per anchor, created with an exclusive flag, under `AUDIT_ANCHOR_DIR`. It lives on the application host, so it is not independent of whoever controls that host. It is refused in production (SIM-01).
   - **disabled:** anchoring off. This is the production default until a real store is chosen.
   - A real store (object storage with a compliance-mode retention lock, such as S3 Object Lock; or a transparency log) is added with the hosting, behind the same port, in an account the database operators cannot write to.
3. **Job** `AnchorAuditHead`:
   - reads the head from committed data in a tenant transaction, and writes the anchor after the transaction, so an anchor never names a rolled-back event;
   - skips when the head is already anchored;
   - records no audit event, because anchoring changes nothing in the database and an audit event would move the head again;
   - runs per shop as the outbox topic `audit.anchor` (hourly is the proposed schedule, a deployment setting like `tracking.poll`), or for all shops with `npm run audit:anchor -- [--tenant <slug>]`.
4. **Verification:**
   - `GET /audit-logs/verify` and `npm run audit:verify` recompute the chain **and** compare every anchor with the event at its position;
   - `ok` is true only when both agree;
   - the reason for a failed comparison is `anchor mismatch` (rewritten) or `anchored event missing` (cut).

## Consequences
- **What is detected:**
  - a rewrite of anything up to the latest anchor;
  - a cut that removes an anchored event.
- **What is not detected:** a change after the latest anchor. The exposure window is one anchoring interval.
- **Until a real store is bound:**
  - production runs with anchoring disabled;
  - the guarantee in production stays the Phase 0 one (triggers plus recomputation).
- **Store independence:** a real store must sit in a separate account with retention locked in compliance mode. Otherwise the person who could rewrite the database could also rewrite the anchors.
- **Backups:** a restore older than the latest anchor fails the comparison, as it should. Restore drills compare against the anchors of the moment of the backup (the anchors carry `anchoredAt`).

## Verification
- **ANC-01:** one anchor per head change; write-once refusals; read-only files; anchors are per shop; the endpoint reports the anchors.
- **ANC-02:** a consistent rewrite passes `audit_verify_chain` but fails against the anchor (`anchor mismatch`).
- **ANC-03:** a cut tail passes the recomputation but an anchored event is missing.
- **ANC-04:** production refuses the simulated store; production defaults to disabled; the disabled path; input validation.
