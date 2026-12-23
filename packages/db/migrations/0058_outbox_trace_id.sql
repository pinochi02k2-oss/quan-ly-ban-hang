-- Phase 12, step 11.H.2a (ADR-022 WO-2): the trace id of an outbox event.
--
-- One server-made UUID follows a request into its events, their jobs and their audit rows. The application fills the
-- column from the transaction-local setting app.trace_id. NULL means none: rows from before this migration, rows from
-- an older API, and events made outside a request or job. A worker then uses the event's own id.
--
-- Additive. outbox_claim() returns whole rows, so it returns the new column without being replaced, and code that
-- selects named columns does not see it. The table grants of 0005 (SELECT, INSERT) cover the column. The audit log needs
-- no change: its trace is a key inside data, which the hash chain already covers.

ALTER TABLE outbox_events ADD COLUMN trace_id uuid;
