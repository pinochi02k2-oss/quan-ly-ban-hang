-- Stop temporary objects from taking over names inside database functions.
--
-- PostgreSQL searches the session's temporary schema first for relation AND type names unless search_path
-- lists pg_temp explicitly, and lsc_app holds TEMPORARY. A temporary table could answer an unqualified relation
-- name; a temporary table named "record" or a temporary domain named "text" could change what a guard declares
-- or what the audit hash is computed over.
--
-- Eight SECURITY INVOKER functions are restated as their current definitions with two differences only:
-- "public." added at 18 relation references, and SET search_path = public, pg_temp (pg_temp last, as the
-- SECURITY DEFINER functions already have it). audit_event_hash keeps its body and gets the same setting.
-- redaction_once keeps its body and gets the setting too: a type "text" with casts could rename the column it
-- checks. app_current_tenant and app_current_user are used by RLS, where a SET clause would stop inlining, so
-- only their cast is qualified: a temporary domain "uuid" ran the caller's CHECK code inside them.
-- CREATE OR REPLACE and ALTER FUNCTION keep the owner, the ACL and the trigger bindings. No privilege change.
--
-- Not covered here: the application's own queries, the other functions without a pinned search_path, and the
-- owner-only platform_* functions.

-- from 0011_simulation_guard_readiness.sql
CREATE OR REPLACE FUNCTION forbid_simulated_in_production() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF NEW.is_simulated AND (SELECT environment FROM public.deployment_environment) = 'production' THEN
    RAISE EXCEPTION 'simulated data is not allowed in production (table %)', TG_TABLE_NAME USING ERRCODE = '42501';
  END IF;
  RETURN NEW;
END $$;

-- from 0015_payments.sql
CREATE OR REPLACE FUNCTION payment_transactions_refund_cap() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  orig public.payment_transactions%ROWTYPE;
  already numeric;
BEGIN
  IF NEW.original_transaction_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO orig FROM public.payment_transactions WHERE tenant_id = NEW.tenant_id AND id = NEW.original_transaction_id FOR UPDATE;
  IF orig.type <> 'PAYMENT' OR orig.order_id <> NEW.order_id THEN
    RAISE EXCEPTION 'payment_transactions: only a payment of the same order can be refunded' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(amount), 0) INTO already FROM public.payment_transactions
   WHERE tenant_id = NEW.tenant_id AND original_transaction_id = NEW.original_transaction_id AND status NOT IN ('REJECTED', 'FAILED');
  IF already + NEW.amount > orig.amount THEN
    RAISE EXCEPTION 'payment_transactions: refunds exceed the original payment' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

-- from 0027_carrier_results.sql
CREATE OR REPLACE FUNCTION carrier_batch_results_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE f record;
BEGIN
  IF TG_OP = 'UPDATE' THEN
    IF (NEW.tenant_id, NEW.approval_item_id, NEW.decision_id, NEW.version_id, NEW.export_item_id, NEW.order_id, NEW.shipping_account_id, NEW.carrier_code, NEW.client_order_code, NEW.cod_sent, NEW.is_simulated, NEW.created_at)
       IS DISTINCT FROM (OLD.tenant_id, OLD.approval_item_id, OLD.decision_id, OLD.version_id, OLD.export_item_id, OLD.order_id, OLD.shipping_account_id, OLD.carrier_code, OLD.client_order_code, OLD.cod_sent, OLD.is_simulated, OLD.created_at) THEN
      RAISE EXCEPTION 'carrier_batch_results: submission facts are immutable' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.status = 'SUCCEEDED' AND NEW.status IS DISTINCT FROM 'SUCCEEDED' THEN
      RAISE EXCEPTION 'carrier_batch_results: a successful submission is final' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF OLD.status = 'FAILED_FINAL' AND NEW.status IS DISTINCT FROM 'FAILED_FINAL' THEN
      RAISE EXCEPTION 'carrier_batch_results: a final failure is final' USING ERRCODE = 'integrity_constraint_violation';
    END IF;
    IF NEW.status <> 'REQUESTING' OR OLD.status = 'REQUESTING' THEN
      RETURN NEW; -- recording an outcome: the approval was checked when the request started
    END IF;
  END IF;
  SELECT ai.outcome, ai.decision_id, ai.version_id, ai.export_item_id, ai.order_id,
         d.resulting_status, (inv.id IS NOT NULL) AS invalidated,
         v.status AS version_status, b.current_version_id, e.final_cod
    INTO f
    FROM public.approval_items ai
    JOIN public.approval_decisions d ON d.tenant_id = ai.tenant_id AND d.id = ai.decision_id
    LEFT JOIN public.approval_invalidations inv ON inv.tenant_id = d.tenant_id AND inv.decision_id = d.id
    JOIN public.order_export_versions v ON v.tenant_id = ai.tenant_id AND v.id = ai.version_id
    JOIN public.order_export_batches b ON b.tenant_id = v.tenant_id AND b.id = v.batch_id
    JOIN public.order_export_items e ON e.tenant_id = ai.tenant_id AND e.id = ai.export_item_id
   WHERE ai.tenant_id = NEW.tenant_id AND ai.id = NEW.approval_item_id;
  IF NOT FOUND OR f.outcome <> 'APPROVED' OR f.resulting_status NOT IN ('APPROVED', 'PARTIALLY_APPROVED') OR f.invalidated
     OR f.version_status NOT IN ('APPROVED', 'PARTIALLY_APPROVED', 'SUBMITTING', 'PARTIALLY_SUBMITTED')
     OR f.current_version_id IS DISTINCT FROM f.version_id
     OR (f.decision_id, f.version_id, f.export_item_id, f.order_id) IS DISTINCT FROM (NEW.decision_id, NEW.version_id, NEW.export_item_id, NEW.order_id) THEN
    RAISE EXCEPTION 'DB-4: no carrier submission without an APPROVED, non-invalidated item of the current version' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.cod_sent <> f.final_cod THEN
    RAISE EXCEPTION 'DB-6: cod_sent must equal the frozen final_cod' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

-- from 0024_approvals.sql
CREATE OR REPLACE FUNCTION approval_decisions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE v record;
BEGIN
  SELECT ver.status, ver.version_no, ver.content_hash, ver.batch_id, b.current_version_id INTO v
    FROM public.order_export_versions ver JOIN public.order_export_batches b ON b.tenant_id = ver.tenant_id AND b.id = ver.batch_id
   WHERE ver.tenant_id = NEW.tenant_id AND ver.id = NEW.export_version_id;
  IF NOT FOUND OR v.status <> 'PENDING_APPROVAL' OR v.current_version_id IS DISTINCT FROM NEW.export_version_id
     OR v.batch_id <> NEW.export_batch_id OR v.version_no <> NEW.version_no OR v.content_hash <> NEW.content_hash_seen THEN
    RAISE EXCEPTION 'approval_decisions: the version is not the current version awaiting approval with this hash' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

-- from 0010_central_operations.sql
CREATE OR REPLACE FUNCTION service_authorizations_check_scopes() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM unnest(NEW.scopes) s WHERE s NOT IN (SELECT permission_code FROM public.delegable_scopes)) THEN
    RAISE EXCEPTION 'scope is not delegable' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- from 0035_shipment_followups.sql
CREATE OR REPLACE FUNCTION followup_attempts_only_while_active() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE f_status text; s_status text;
BEGIN
  SELECT f.status, s.status INTO f_status, s_status
    FROM public.shipment_followups f JOIN public.shipments s ON s.id = f.shipment_id
   WHERE f.id = NEW.followup_id;
  IF f_status IS DISTINCT FROM 'ACTIVE' OR s_status IN ('DELIVERED', 'CANCELLED', 'RETURNED') THEN
    RAISE EXCEPTION 'followup_attempts: the follow-up has stopped' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;

-- from 0006_rename_to_directive_names.sql
CREATE OR REPLACE FUNCTION audit_events_chain() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE
  v_last_seq  bigint;
  v_last_hash text;
BEGIN
  -- Serialise appends per tenant so seq is gap-free and prev_hash is always the true predecessor.
  PERFORM pg_advisory_xact_lock(hashtextextended('audit:' || NEW.tenant_id::text, 0));
  SELECT e.seq, e.hash INTO v_last_seq, v_last_hash
    FROM public.audit_logs e WHERE e.tenant_id = NEW.tenant_id ORDER BY e.seq DESC LIMIT 1;
  NEW.seq         := coalesce(v_last_seq, 0) + 1;
  NEW.prev_hash   := coalesce(v_last_hash, repeat('0', 64));
  NEW.occurred_at := clock_timestamp();
  NEW.data        := coalesce(NEW.data, '{}'::jsonb);
  NEW.hash        := audit_event_hash(NEW.prev_hash, NEW.tenant_id, NEW.seq, NEW.occurred_at,
                       NEW.actor_user_id, NEW.action, NEW.entity_type, NEW.entity_id, NEW.data);
  RETURN NEW;
END $$;

-- from 0006_rename_to_directive_names.sql
CREATE OR REPLACE FUNCTION audit_verify_chain(p_tenant uuid)
RETURNS TABLE (ok boolean, events_checked bigint, first_bad_seq bigint, reason text, head_hash text)
LANGUAGE plpgsql STABLE SET search_path = public, pg_temp AS $$
DECLARE
  r              public.audit_logs%ROWTYPE;
  v_expect_prev  text := repeat('0', 64);
  v_expect_seq   bigint := 1;
  v_n            bigint := 0;
BEGIN
  FOR r IN SELECT * FROM public.audit_logs e WHERE e.tenant_id = p_tenant ORDER BY e.seq LOOP
    v_n := v_n + 1;
    IF r.seq <> v_expect_seq THEN
      RETURN QUERY SELECT false, v_n, r.seq, 'sequence gap'::text, NULL::text; RETURN;
    END IF;
    IF r.prev_hash <> v_expect_prev THEN
      RETURN QUERY SELECT false, v_n, r.seq, 'prev_hash mismatch'::text, NULL::text; RETURN;
    END IF;
    IF r.hash <> audit_event_hash(r.prev_hash, r.tenant_id, r.seq, r.occurred_at, r.actor_user_id,
                                  r.action, r.entity_type, r.entity_id, r.data) THEN
      RETURN QUERY SELECT false, v_n, r.seq, 'hash mismatch'::text, NULL::text; RETURN;
    END IF;
    v_expect_prev := r.hash;
    v_expect_seq  := r.seq + 1;
  END LOOP;
  RETURN QUERY SELECT true, v_n, NULL::bigint, NULL::text, v_expect_prev;
END $$;

-- from 0002_audit_outbox_functions.sql: audit_events_chain and audit_verify_chain compute every hash with it.
ALTER FUNCTION audit_event_hash(text, uuid, bigint, timestamptz, uuid, text, text, text, jsonb)
  SET search_path = public, pg_temp;

-- from 0037_privacy.sql
ALTER FUNCTION redaction_once() SET search_path = public, pg_temp;

-- from 0001_foundation.sql
CREATE OR REPLACE FUNCTION app_current_tenant() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.tenant_id', true), '')::pg_catalog.uuid $$;

CREATE OR REPLACE FUNCTION app_current_user() RETURNS uuid
LANGUAGE sql STABLE AS $$ SELECT nullif(current_setting('app.user_id', true), '')::pg_catalog.uuid $$;
