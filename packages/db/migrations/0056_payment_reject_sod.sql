-- Phase 12, step 11.C (ADR-016 D3.4): the recorder of a payment cannot reject it, also outside the use cases.
--
-- payment_transactions_guard (0015) is restated with its body unchanged and one added check: a move to REJECTED is
-- refused when the acting user (app.user_id) is the row's recorded_by. A session without an acting user (worker,
-- system actor) has app_current_user() NULL, the comparison is NULL, and nothing is refused. Rows already REJECTED
-- are not touched; the rule applies to new rejections only (D3.5).
--
-- The function also gets SET search_path = public, pg_temp, as 0040 gave the guards that name relations, and the
-- one function it calls is schema-qualified. CREATE OR REPLACE keeps the owner, the ACL (PUBLIC's EXECUTE was
-- revoked in 0039) and the trigger binding. No grant changes. RejectPayment and RejectReconciliationItem refuse the
-- recorder first (403 SEPARATION_OF_DUTIES); this is the backstop. Disposable databases only (Phase 12 Q3).

CREATE OR REPLACE FUNCTION payment_transactions_guard() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
BEGIN
  IF (NEW.tenant_id, NEW.order_id, NEW.customer_id, NEW.provider, NEW.provider_transaction_ref, NEW.provider_response_ref, NEW.amount,
      NEW.currency, NEW.method, NEW.type, NEW.purpose, NEW.occurred_at, NEW.original_transaction_id, NEW.transfer_group_id,
      NEW.note, NEW.recorded_by, NEW.created_at)
     IS DISTINCT FROM
     (OLD.tenant_id, OLD.order_id, OLD.customer_id, OLD.provider, OLD.provider_transaction_ref, OLD.provider_response_ref, OLD.amount,
      OLD.currency, OLD.method, OLD.type, OLD.purpose, OLD.occurred_at, OLD.original_transaction_id, OLD.transfer_group_id,
      OLD.note, OLD.recorded_by, OLD.created_at) THEN
    RAISE EXCEPTION 'payment_transactions: recorded facts are immutable (L-1)' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  IF NEW.status <> OLD.status AND NOT (
       (OLD.status = 'PENDING'  AND NEW.status IN ('VERIFIED', 'REJECTED', 'FAILED')) OR
       (OLD.status = 'VERIFIED' AND NEW.status = 'DISPUTED') OR
       (OLD.status = 'DISPUTED' AND NEW.status IN ('VERIFIED', 'REJECTED'))) THEN
    RAISE EXCEPTION 'payment_transactions: transition % -> % is not allowed', OLD.status, NEW.status USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  -- D3 (11.C): whoever recorded a transaction never rejects it.
  IF NEW.status = 'REJECTED' AND OLD.status <> 'REJECTED' AND public.app_current_user() = OLD.recorded_by THEN
    RAISE EXCEPTION 'D3: the recorder of a payment cannot reject it' USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
