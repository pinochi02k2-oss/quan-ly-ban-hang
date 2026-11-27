-- Phase 7.1: post-livestream consolidation runs (EXCEL_EXPORT_SPECIFICATION §2, AUTOMATION_WORKFLOWS §3).
-- A run gathers the livestream's orders, finishes comment processing, reallocates stock first come
-- first served by platform time, and recomputes payment summaries. Later steps (address validation,
-- export versions) attach their results to the run.

CREATE TABLE consolidation_runs (
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  livestream_id  uuid NOT NULL,
  run_no         int NOT NULL CHECK (run_no >= 1),
  trigger        text NOT NULL CHECK (trigger IN ('LIVESTREAM_ENDED', 'MANUAL')),
  status         text NOT NULL DEFAULT 'RUNNING' CHECK (status IN ('RUNNING', 'COMPLETED', 'FAILED')),
  stats          jsonb NOT NULL DEFAULT '{}'::jsonb CHECK (jsonb_typeof(stats) = 'object'),
  started_by     uuid REFERENCES users (id),
  started_at     timestamptz NOT NULL DEFAULT now(),
  completed_at   timestamptz,
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, livestream_id, run_no),
  FOREIGN KEY (tenant_id, livestream_id) REFERENCES livestreams (tenant_id, id),
  CHECK ((status = 'RUNNING') = (completed_at IS NULL))
);
-- The livestream.ended event consolidates once, however often it is delivered.
CREATE UNIQUE INDEX consolidation_runs_auto_uq ON consolidation_runs (tenant_id, livestream_id) WHERE trigger = 'LIVESTREAM_ENDED';

ALTER TABLE consolidation_runs ENABLE ROW LEVEL SECURITY;
CREATE POLICY tenant_isolation ON consolidation_runs TO lsc_app
  USING (tenant_id = app_current_tenant()) WITH CHECK (tenant_id = app_current_tenant());

GRANT SELECT, INSERT ON consolidation_runs TO lsc_app;
GRANT UPDATE (status, stats, completed_at) ON consolidation_runs TO lsc_app;
