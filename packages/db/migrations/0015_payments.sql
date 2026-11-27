-- Phase 6.6: payment ledger (FINANCIAL_AND_COD_RULES §3, L-1..L-7) and the order payment summary projection (§4).
-- Money is numeric(19,0) whole VND (ADR-003). Amounts are always positive; `type` gives the direction.

CREATE TABLE payment_transactions (
  tenant_id                 uuid NOT NULL REFERENCES tenants (id),
  id                        uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  order_id                  uuid NOT NULL,
  customer_id               uuid NOT NULL,
  provider                  text NOT NULL DEFAULT 'MANUAL' CHECK (provider ~ '^[A-Z0-9_]{2,32}$'),
  provider_transaction_ref  text CHECK (provider_transaction_ref IS NULL OR length(provider_transaction_ref) BETWEEN 1 AND 200),
  provider_response_ref     text CHECK (provider_response_ref IS NULL OR length(provider_response_ref) <= 200),
  amount                    numeric(19,0) NOT NULL CHECK (amount > 0),
  currency                  char(3) NOT NULL DEFAULT 'VND' CHECK (currency = 'VND'),
  method                    text NOT NULL CHECK (method IN ('BANK_TRANSFER', 'EWALLET', 'CASH', 'PLATFORM', 'CARRIER_COD_REMITTANCE', 'OTHER')),
  type                      text NOT NULL CHECK (type IN ('PAYMENT', 'REFUND', 'REVERSAL', 'CHARGEBACK', 'TRANSFER_IN', 'TRANSFER_OUT')),
  purpose                   text NOT NULL CHECK (purpose IN ('DEPOSIT', 'BALANCE', 'FULL', 'OTHER')),
  status                    text NOT NULL DEFAULT 'PENDING' CHECK (status IN ('PENDING', 'VERIFIED', 'FAILED', 'REJECTED', 'DISPUTED')),
  reconciliation_status     text NOT NULL DEFAULT 'UNRECONCILED' CHECK (reconciliation_status IN ('UNRECONCILED', 'MATCHED', 'MISMATCH', 'MANUALLY_CONFIRMED')),
  occurred_at               timestamptz NOT NULL,
  -- L-7: refunds, reversals and chargebacks point at the payment they undo.
  original_transaction_id   uuid,
  -- L-6: both legs of a transfer share a group id (merge/split, a later step).
  transfer_group_id         uuid,
  evidence_ref              text CHECK (evidence_ref IS NULL OR length(evidence_ref) BETWEEN 1 AND 500),
  note                      text CHECK (note IS NULL OR length(note) <= 1000),
  recorded_by               uuid NOT NULL REFERENCES users (id),
  verified_by               uuid REFERENCES users (id),
  verified_at               timestamptz,
  created_at                timestamptz NOT NULL DEFAULT now(),
  updated_at                timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, customer_id) REFERENCES customers (tenant_id, id),
  FOREIGN KEY (tenant_id, original_transaction_id) REFERENCES payment_transactions (tenant_id, id),
  -- L-4: whoever verifies is never whoever recorded.
  CHECK (verified_by IS NULL OR verified_by <> recorded_by),
  CHECK ((status IN ('VERIFIED', 'DISPUTED')) = (verified_by IS NOT NULL AND verified_at IS NOT NULL) OR status IN ('REJECTED', 'FAILED')),
  CHECK ((type IN ('REFUND', 'REVERSAL', 'CHARGEBACK')) = (original_transaction_id IS NOT NULL)),
  CHECK ((type IN ('TRANSFER_IN', 'TRANSFER_OUT')) = (transfer_group_id IS NOT NULL)),
  CHECK (reconciliation_status <> 'MANUALLY_CONFIRMED' OR evidence_ref IS NOT NULL)
);
-- L-2 / D-1: a provider transaction is recorded once per shop.
CREATE UNIQUE INDEX payment_transactions_provider_ref_uq ON payment_transactions (tenant_id, provider, provider_transaction_ref) WHERE provider_transaction_ref IS NOT NULL;
CREATE INDEX payment_transactions_order_idx ON payment_transactions (tenant_id, order_id);
CREATE INDEX payment_transactions_original_idx ON payment_transactions (tenant_id, original_transaction_id) WHERE original_transaction_id IS NOT NULL;

-- L-1: the row is immutable except its status projection, which may only move along allowed transitions.
CREATE FUNCTION payment_transactions_guard() RETURNS trigger LANGUAGE plpgsql AS $$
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
  RETURN NEW;
END $$;
CREATE TRIGGER payment_transactions_guard BEFORE UPDATE ON payment_transactions FOR EACH ROW EXECUTE FUNCTION payment_transactions_guard();

-- L-7 (defence in depth; the use case checks first): an undo never exceeds its payment, and only payments can be undone.
CREATE FUNCTION payment_transactions_refund_cap() RETURNS trigger LANGUAGE plpgsql AS $$
DECLARE
  orig payment_transactions%ROWTYPE;
  already numeric;
BEGIN
  IF NEW.original_transaction_id IS NULL THEN RETURN NEW; END IF;
  SELECT * INTO orig FROM payment_transactions WHERE tenant_id = NEW.tenant_id AND id = NEW.original_transaction_id FOR UPDATE;
  IF orig.type <> 'PAYMENT' OR orig.order_id <> NEW.order_id THEN
    RAISE EXCEPTION 'payment_transactions: only a payment of the same order can be refunded' USING ERRCODE = 'check_violation';
  END IF;
  SELECT coalesce(sum(amount), 0) INTO already FROM payment_transactions
   WHERE tenant_id = NEW.tenant_id AND original_transaction_id = NEW.original_transaction_id AND status NOT IN ('REJECTED', 'FAILED');
  IF already + NEW.amount > orig.amount THEN
    RAISE EXCEPTION 'payment_transactions: refunds exceed the original payment' USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER payment_transactions_refund_cap BEFORE INSERT ON payment_transactions FOR EACH ROW EXECUTE FUNCTION payment_transactions_refund_cap();

-- Append-only history of every status / reconciliation change (L-1).
CREATE TABLE payment_transaction_events (
  tenant_id            uuid NOT NULL,
  id                   uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  transaction_id       uuid NOT NULL,
  from_status          text,
  to_status            text NOT NULL,
  from_reconciliation  text,
  to_reconciliation    text NOT NULL,
  actor_user_id        uuid NOT NULL REFERENCES users (id),
  reason               text CHECK (reason IS NULL OR length(reason) <= 500),
  evidence_ref         text CHECK (evidence_ref IS NULL OR length(evidence_ref) <= 500),
  created_at           timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, transaction_id) REFERENCES payment_transactions (tenant_id, id)
);
CREATE INDEX payment_transaction_events_tx_idx ON payment_transaction_events (tenant_id, transaction_id, created_at);

-- Projection of OrderFinancialCalculator output, rebuilt in the same transaction as every order or ledger change.
CREATE TABLE order_payment_summaries (
  tenant_id                uuid NOT NULL,
  order_id                 uuid NOT NULL,
  calc_version             text NOT NULL,
  merchandise_total        numeric(19,0) NOT NULL CHECK (merchandise_total >= 0),
  net_verified_paid        numeric(19,0) NOT NULL,
  outstanding_merchandise  numeric(19,0) NOT NULL CHECK (outstanding_merchandise >= 0),
  final_cod                numeric(19,0) NOT NULL CHECK (final_cod >= 0),
  payment_status           text NOT NULL,
  blocks_submission        boolean NOT NULL,
  reason_codes             text[] NOT NULL,
  input_hash               text NOT NULL CHECK (input_hash ~ '^[0-9a-f]{64}$'),
  computed_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (tenant_id, order_id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id)
);
CREATE INDEX order_payment_summaries_status_idx ON order_payment_summaries (tenant_id, payment_status);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payment_transactions', 'payment_transaction_events', 'order_payment_summaries'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

-- Ledger rows: insert + status projection update only (trigger-guarded). Events: append-only. No DELETE anywhere.
GRANT SELECT, INSERT, UPDATE ON payment_transactions, order_payment_summaries TO lsc_app;
GRANT SELECT, INSERT ON payment_transaction_events TO lsc_app;
