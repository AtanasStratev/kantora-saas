-- migrate:up

-- ============================================================================
-- The company's bank accounts (docs/phase4-plan.md step 3, ADR-0024).
--   * The IBAN is encrypted in the application (AES-256-GCM, key outside the database):
--     `iban_enc` holds only ciphertext with its key version; `iban_index` is an HMAC for
--     exact lookup (a statement's IBAN); `iban_last4` is for lists. Plain IBANs never
--     reach the database, the audit log or the logs.
--   * `currency` is the account's currency (ISO 4217 letters); `account_id` the ledger
--     account it posts to, chosen from the chart (no numbers in code).
-- ============================================================================
CREATE TABLE app.bank_account (
  office_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  bank_name   text NOT NULL DEFAULT '' CHECK (length(bank_name) <= 100),
  iban_enc    text NOT NULL CHECK (iban_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  iban_index  text NOT NULL CHECK (iban_index ~ '^[0-9a-f]{64}$'),
  iban_last4  text NOT NULL CHECK (iban_last4 ~ '^[A-Z0-9]{4}$'),
  currency    char(3) NOT NULL CHECK (currency ~ '^[A-Z]{3}$'),
  account_id  uuid NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  UNIQUE (company_id, iban_index),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, account_id) REFERENCES app.account (office_id, company_id, id)
);

ALTER TABLE app.bank_account ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY bank_account_select ON app.bank_account FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY bank_account_write ON app.bank_account FOR ALL TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_manage_chart()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_manage_chart()));
-- No DELETE: an account used in statements is deactivated instead.
GRANT SELECT, INSERT, UPDATE ON app.bank_account TO app_user;

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.bank_account
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TABLE app.bank_account;
