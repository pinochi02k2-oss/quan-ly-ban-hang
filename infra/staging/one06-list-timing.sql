-- ONE-06 drill, step 8.4b (docs/STAGING_RUNBOOK.md): times the queries of the two work lists of PR #117,
-- GET /order-holds and GET /carrier-results/awaiting-reconciliation, on the drill copy, at drill volume. Neither has a
-- supporting index; the numbers decide whether an index migration is needed later.
--
-- The two SELECTs are copied from PR #117 (branch claude/jolly-bouman-293252, commit aaaacaa:
-- PgOrderHoldRepository.listPage and PgResolutionRepository.awaitingPage), first page, default filters, limit 100 (+1),
-- with the parameters written in. If those queries change, change this file with them.
--
-- Read-only: one transaction, rolled back. As lsc_app with the tenant set the way Db.inTenantRaw sets it, so row-level
-- security applies as in the application. Run on the database host:
--   sudo -u postgres psql -d lsc_drill_copy -v ON_ERROR_STOP=1 -v tenant=<a generated tenant id> -f one06-list-timing.sql
\timing on
BEGIN READ ONLY;
SET LOCAL ROLE lsc_app;
SELECT set_config('app.tenant_id', :'tenant', true), set_config('app.user_id', '', true);

\echo '== scale (this tenant)'
SELECT (SELECT count(*) FROM order_holds WHERE state = 'OPEN') AS open_holds,
       (SELECT count(*) FROM carrier_batch_results) AS carrier_rows,
       (SELECT count(*) FROM carrier_batch_results WHERE status IN ('UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING')) AS awaiting_rows;

\echo '== GET /order-holds (state OPEN, first page)'
EXPLAIN (ANALYZE, BUFFERS)
SELECT h.id, h.order_id AS "orderId", h.state, h.case_no AS "caseNo", h.opened_at AS "openedAt", h.resolved_at AS "resolvedAt", h.resolved_by AS "resolvedBy",
       (SELECT count(*)::int FROM order_hold_events e WHERE e.tenant_id = h.tenant_id AND e.hold_id = h.id AND e.case_no = h.case_no) AS "eventsInCase",
       (SELECT max(e.created_at) FROM order_hold_events e WHERE e.tenant_id = h.tenant_id AND e.hold_id = h.id) AS "lastEventAt",
       to_char(h.opened_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "keysetAt"
  FROM order_holds h
 WHERE h.state = 'OPEN'
 ORDER BY h.opened_at, h.id
 LIMIT 101;

\echo '== GET /carrier-results/awaiting-reconciliation (all awaiting statuses, first page)'
EXPLAIN (ANALYZE, BUFFERS)
SELECT * FROM (
  SELECT cbr.id, cbr.order_id AS "orderId", v.batch_id AS "batchId", cbr.version_id AS "versionId", cbr.carrier_code AS "carrierCode", cbr.source, cbr.status,
         cbr.client_order_code AS "clientOrderCode", cbr.is_simulated AS "isSimulated", cbr.created_at AS "createdAt", cbr.uncertain_at AS "uncertainAt",
         oq.id AS "requestId", oq.requested_by AS "requestedBy", oq.reason AS "requestReason", oq.created_at AS "requestCreatedAt",
         (cbr.status IN ('MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING') AND NOT EXISTS (
            SELECT 1 FROM tenant_members m JOIN users u ON u.id = m.user_id
             WHERE m.tenant_id = app_current_tenant() AND m.status = 'active' AND u.status = 'active' AND u.totp_enabled
               AND EXISTS (SELECT 1 FROM tenant_member_roles mr JOIN roles ro ON ro.tenant_id = mr.tenant_id AND ro.id = mr.role_id WHERE mr.membership_id = m.id AND ro.code = ANY(ARRAY['carrier_outcome_resolver']))
               AND EXISTS (SELECT 1 FROM tenant_member_roles mr JOIN roles ro ON ro.tenant_id = mr.tenant_id AND ro.id = mr.role_id WHERE mr.membership_id = m.id AND ro.code = ANY(ARRAY['shop_owner', 'shop_manager']))
               AND NOT EXISTS (SELECT 1 FROM tenant_member_roles mr JOIN roles ro ON ro.tenant_id = mr.tenant_id AND ro.id = mr.role_id WHERE mr.membership_id = m.id AND ro.code = ANY(ARRAY['carrier_file_submitter', 'carrier_reconciliation_resolver']))
               AND NOT EXISTS (SELECT 1 FROM operator_assignments a WHERE a.operator_user_id = m.user_id AND a.status = 'active' AND (a.valid_until IS NULL OR a.valid_until > clock_timestamp()))
               AND m.user_id NOT IN (SELECT user_id FROM (
                     SELECT r.created_by AS user_id FROM carrier_batch_results r WHERE r.id = cbr.id AND r.created_by IS NOT NULL
                     UNION SELECT q.requested_by FROM carrier_reconciliation_requests q WHERE q.id = oq.id AND q.requested_by IS NOT NULL
                     UNION SELECT d.requested_by FROM carrier_dispatch_items i JOIN carrier_dispatches d ON d.tenant_id = i.tenant_id AND d.id = i.dispatch_id
                            JOIN carrier_batch_results r ON r.tenant_id = i.tenant_id AND r.approval_item_id = i.approval_item_id WHERE r.id = cbr.id) x WHERE user_id IS NOT NULL))) AS "awaitingIndependentResolver",
         to_char(cbr.created_at AT TIME ZONE 'UTC', 'YYYY-MM-DD"T"HH24:MI:SS.US"Z"') AS "keysetAt"
    FROM carrier_batch_results cbr
    JOIN order_export_versions v ON v.tenant_id = cbr.tenant_id AND v.id = cbr.version_id
    LEFT JOIN carrier_reconciliation_requests oq ON oq.tenant_id = cbr.tenant_id AND oq.result_id = cbr.id AND oq.status = 'OPEN'
   WHERE cbr.status = ANY(ARRAY['UNKNOWN_NEEDS_RECONCILIATION', 'MANUAL_RECONCILIATION', 'MANUAL_SUBMITTING'])
) s
ORDER BY s."createdAt", s.id
LIMIT 101;

ROLLBACK;
