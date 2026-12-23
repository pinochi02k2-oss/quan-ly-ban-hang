-- Phase 12, repair of 10.5 (docs/phase-12/STEP_ERASURE_RACE_PLAN.md): an erased customer gets no new personal data. The use
-- cases answer 409 CUSTOMER_ERASED; the triggers keep the same rule for every writer, also one that is written later.
--
-- 1. New rows of an erased customer are refused: orders, addresses, platform accounts, messages and consents.
-- 2. An erased address cannot be filled again. Its two sealed columns are left out, because a key rotation seals them anew,
--    so a statement that sets only those is not refused. The erasure changes the addresses before it marks the customer.
--
-- Left out on purpose: payment_transactions (a late refund must be recorded) and customer_risk_events (a carrier can report
-- a return after the erasure; that row holds no personal data).
--
-- No table, column, policy or row changes, and NO BACK-FILL: what an erased customer already got stays. No deployed database
-- has such rows. Disposable databases only (Phase 12 Q3).

CREATE FUNCTION customer_not_erased() RETURNS trigger LANGUAGE plpgsql SET search_path = public, pg_temp AS $$
DECLARE erased timestamptz;
BEGIN
  -- FOR KEY SHARE is the lock of the foreign key. It waits for an erasure that is running, then reads what that has left.
  SELECT c.erased_at INTO erased FROM public.customers c WHERE c.tenant_id = NEW.tenant_id AND c.id = NEW.customer_id FOR KEY SHARE;
  IF erased IS NOT NULL THEN
    RAISE EXCEPTION '%: the customer has been erased', TG_TABLE_NAME USING ERRCODE = 'integrity_constraint_violation';
  END IF;
  RETURN NEW;
END $$;
REVOKE EXECUTE ON FUNCTION public.customer_not_erased() FROM PUBLIC;

CREATE TRIGGER orders_customer_not_erased BEFORE INSERT ON orders FOR EACH ROW EXECUTE FUNCTION customer_not_erased();
CREATE TRIGGER customer_addresses_customer_not_erased BEFORE INSERT ON customer_addresses FOR EACH ROW EXECUTE FUNCTION customer_not_erased();
CREATE TRIGGER customer_identities_customer_not_erased BEFORE INSERT ON customer_identities FOR EACH ROW EXECUTE FUNCTION customer_not_erased();
CREATE TRIGGER messages_customer_not_erased BEFORE INSERT ON messages FOR EACH ROW EXECUTE FUNCTION customer_not_erased();
CREATE TRIGGER consent_records_customer_not_erased BEFORE INSERT ON consent_records FOR EACH ROW EXECUTE FUNCTION customer_not_erased();

CREATE TRIGGER customer_addresses_stay_erased
  BEFORE UPDATE OF recipient_name, phone_hmac, province_code, district_code, ward_code, status, is_default ON customer_addresses
  FOR EACH ROW EXECUTE FUNCTION customer_not_erased();
