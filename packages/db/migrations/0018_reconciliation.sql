-- Phase 6.8: payee accounts (VietQR), bank-statement import and reconciliation (FR-PAY-2, FR-REC-1,
-- FINANCIAL_AND_COD_RULES §3 D-1..D-3, INTEGRATION_SPECIFICATION §5).
-- Matches are PROPOSALS: a finance reviewer confirms each one (VERIFIED + MATCHED). Auto-matching
-- needs an owner-approved policy (step 6.9) and is not enabled here.

-- The shop's receiving bank account, printed in VietQR codes (not a secret: it is on every QR).
CREATE TABLE payee_accounts (
  tenant_id       uuid NOT NULL REFERENCES tenants (id),
  id              uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  bank_bin        text NOT NULL CHECK (bank_bin ~ '^[0-9]{6}$'),
  account_number  text NOT NULL CHECK (account_number ~ '^[0-9]{6,19}$'),
  account_name    text NOT NULL CHECK (account_name ~ '^[A-Z0-9 ]{1,50}$'),
  is_default      boolean NOT NULL DEFAULT false,
  status          text NOT NULL DEFAULT 'active' CHECK (status IN ('active', 'archived')),
  created_by      uuid REFERENCES users (id),
  created_at      timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  UNIQUE (tenant_id, bank_bin, account_number),
  CHECK (NOT (is_default AND status = 'archived'))
);
CREATE UNIQUE INDEX payee_accounts_one_default ON payee_accounts (tenant_id) WHERE is_default;

CREATE TABLE reconciliation_runs (
  tenant_id      uuid NOT NULL REFERENCES tenants (id),
  id             uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  source         text NOT NULL CHECK (source IN ('BANK_STATEMENT', 'PROVIDER', 'CARRIER_REMITTANCE')),
  format         text NOT NULL CHECK (format ~ '^[A-Z0-9_]{2,32}$'),
  filename       text NOT NULL CHECK (length(filename) BETWEEN 1 AND 200),
  file_sha256    text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  line_count     int NOT NULL CHECK (line_count >= 0),
  credit_count   int NOT NULL CHECK (credit_count >= 0),
  proposed_count int NOT NULL CHECK (proposed_count >= 0),
  duplicate_count int NOT NULL CHECK (duplicate_count >= 0),
  uploaded_by    uuid NOT NULL REFERENCES users (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  UNIQUE (tenant_id, id),
  -- The same file is imported once.
  UNIQUE (tenant_id, file_sha256)
);

CREATE TABLE reconciliation_items (
  tenant_id           uuid NOT NULL,
  id                  uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  run_id              uuid NOT NULL,
  line_no             int NOT NULL CHECK (line_no >= 1),
  -- Bank reference, or a hash of (time, amount, description) when the bank gives none.
  line_key            text NOT NULL CHECK (length(line_key) BETWEEN 1 AND 200),
  bank_ref            text,
  amount              numeric(19,0) NOT NULL CHECK (amount > 0),
  occurred_at         timestamptz NOT NULL,
  description         text NOT NULL CHECK (length(description) <= 500),
  status              text NOT NULL CHECK (status IN ('UNMATCHED', 'PROPOSED', 'CONFIRMED', 'REJECTED', 'MISMATCH')),
  match_rule          text CHECK (match_rule IS NULL OR match_rule IN ('ORDER_REF', 'AMOUNT_TIME')),
  note                text CHECK (note IS NULL OR length(note) <= 200),
  order_id            uuid,
  transaction_id      uuid,
  -- True when the import created the PENDING transaction itself (rejecting the proposal rejects it too).
  created_transaction boolean NOT NULL DEFAULT false,
  decided_by          uuid REFERENCES users (id),
  decided_at          timestamptz,
  UNIQUE (tenant_id, id),
  FOREIGN KEY (tenant_id, run_id) REFERENCES reconciliation_runs (tenant_id, id),
  FOREIGN KEY (tenant_id, order_id) REFERENCES orders (tenant_id, id),
  FOREIGN KEY (tenant_id, transaction_id) REFERENCES payment_transactions (tenant_id, id),
  CHECK ((status IN ('PROPOSED', 'CONFIRMED')) <= (transaction_id IS NOT NULL)),
  CHECK ((status IN ('CONFIRMED', 'REJECTED')) = (decided_at IS NOT NULL))
);
-- D-3: one statement line is reconciled once, even across files (overlapping exports).
CREATE UNIQUE INDEX reconciliation_items_line_uq ON reconciliation_items (tenant_id, line_key);
-- A transaction is matched by at most one live statement line.
CREATE UNIQUE INDEX reconciliation_items_tx_uq ON reconciliation_items (tenant_id, transaction_id) WHERE status IN ('PROPOSED', 'CONFIRMED');
CREATE INDEX reconciliation_items_status_idx ON reconciliation_items (tenant_id, status, occurred_at);

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payee_accounts', 'reconciliation_runs', 'reconciliation_items'] LOOP
    EXECUTE format('ALTER TABLE %I ENABLE ROW LEVEL SECURITY', t);
    EXECUTE format(
      'CREATE POLICY tenant_isolation ON %I TO lsc_app
         USING (tenant_id = app_current_tenant())
         WITH CHECK (tenant_id = app_current_tenant())', t);
  END LOOP;
END $$;

GRANT SELECT, INSERT, UPDATE ON payee_accounts, reconciliation_items TO lsc_app;
GRANT SELECT, INSERT ON reconciliation_runs TO lsc_app;
-- Only the counters change after the run is created.
GRANT UPDATE (credit_count, proposed_count, duplicate_count) ON reconciliation_runs TO lsc_app;
