-- migrate:up

-- ============================================================================
-- Bank statements imported from CSV/Excel with a column mapping (docs/phase4-plan.md
-- step 5, ADR-0026).
--   * bank_import_profile: the mapping last used for a bank account (jsonb, checked by
--     Zod in the application).
--   * bank_statement: one imported file (name, SHA-256); the same file twice is refused.
--   * bank_transaction: one line of a statement. Amount signed (+ money in). The
--     counterparty's IBAN is encrypted like every IBAN (ADR-0024); the duplicate key is an
--     HMAC, so it does not reveal the IBAN either. A line already imported for the account
--     is refused (unique key).
--   * Lines are not in the books yet: they are posted when matched (step 6). Still, a line
--     dated in a locked period is refused here, like every import (CLAUDE.md, rule 4).
--   * A statement can be removed only while none of its lines is posted.
-- ============================================================================
CREATE TABLE app.bank_import_profile (
  office_id        uuid NOT NULL,
  company_id       uuid NOT NULL,
  bank_account_id  uuid NOT NULL,
  mapping          jsonb NOT NULL,
  updated_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (bank_account_id),
  FOREIGN KEY (office_id, company_id, bank_account_id) REFERENCES app.bank_account (office_id, company_id, id)
);

CREATE TABLE app.bank_statement (
  office_id        uuid NOT NULL,
  company_id       uuid NOT NULL,
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  bank_account_id  uuid NOT NULL,
  file_name        text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  file_sha256      text NOT NULL CHECK (file_sha256 ~ '^[0-9a-f]{64}$'),
  imported_by      uuid NOT NULL REFERENCES app.users (id),
  imported_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  UNIQUE (bank_account_id, file_sha256),
  FOREIGN KEY (office_id, company_id, bank_account_id) REFERENCES app.bank_account (office_id, company_id, id)
);

CREATE TABLE app.bank_transaction (
  office_id               uuid NOT NULL,
  company_id              uuid NOT NULL,
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  statement_id            uuid NOT NULL,
  bank_account_id         uuid NOT NULL,
  line_no                 integer NOT NULL CHECK (line_no > 0),
  booking_date            date NOT NULL,
  amount                  numeric(19, 2) NOT NULL CHECK (amount <> 0),
  counterparty_name       text NOT NULL DEFAULT '' CHECK (length(counterparty_name) <= 200),
  counterparty_iban_enc   text CHECK (counterparty_iban_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  counterparty_iban_index text CHECK (counterparty_iban_index ~ '^[0-9a-f]{64}$'),
  description             text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  reference               text NOT NULL DEFAULT '' CHECK (length(reference) <= 100),
  dedupe_key              text NOT NULL CHECK (dedupe_key ~ '^[0-9a-f]{64}$'),
  status                  text NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'posted')),
  entry_id                uuid,
  PRIMARY KEY (id),
  UNIQUE (statement_id, line_no),
  UNIQUE (bank_account_id, dedupe_key),
  CHECK ((counterparty_iban_enc IS NULL) = (counterparty_iban_index IS NULL)),
  CHECK ((status = 'posted') = (entry_id IS NOT NULL)),
  FOREIGN KEY (office_id, company_id, statement_id) REFERENCES app.bank_statement (office_id, company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (office_id, company_id, bank_account_id) REFERENCES app.bank_account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, entry_id) REFERENCES app.journal_entry (office_id, company_id, id)
);
CREATE INDEX bank_transaction_account_date_idx ON app.bank_transaction (bank_account_id, booking_date);

-- A line must fall in an open period of the company; once posted only its link stays.
CREATE FUNCTION app.guard_bank_transaction() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
DECLARE
  v_locked boolean;
BEGIN
  IF TG_OP = 'INSERT' THEN
    SELECT p.locked_at IS NOT NULL INTO v_locked FROM app.period p
     WHERE p.company_id = NEW.company_id AND NEW.booking_date BETWEEN p.start_date AND p.end_date;
    IF v_locked IS NULL THEN
      RAISE EXCEPTION 'За датата % фирмата няма период.', to_char(NEW.booking_date, 'DD.MM.YYYY')
        USING ERRCODE = '23514';
    ELSIF v_locked THEN
      RAISE EXCEPTION 'Периодът на % е заключен: редът не се внася.', to_char(NEW.booking_date, 'DD.MM.YYYY')
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'Осчетоводен ред от извлечение не се изтрива.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF OLD.status = 'open' AND NEW.status = 'posted'
     AND (to_jsonb(NEW) - 'status' - 'entry_id') = (to_jsonb(OLD) - 'status' - 'entry_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Редът от извлечението не се променя.' USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON app.bank_transaction
  FOR EACH ROW EXECUTE FUNCTION app.guard_bank_transaction();

ALTER TABLE app.bank_import_profile ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.bank_statement      ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.bank_transaction    ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;

CREATE POLICY bank_import_profile_select ON app.bank_import_profile FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY bank_import_profile_write ON app.bank_import_profile FOR ALL TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));

CREATE POLICY bank_statement_select ON app.bank_statement FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY bank_statement_write ON app.bank_statement FOR ALL TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting())
              AND imported_by = (SELECT app.current_user_id()));

CREATE POLICY bank_transaction_select ON app.bank_transaction FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY bank_transaction_write ON app.bank_transaction FOR ALL TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));

GRANT SELECT, INSERT, UPDATE ON app.bank_import_profile TO app_user;
GRANT SELECT, INSERT, DELETE ON app.bank_statement TO app_user;
GRANT SELECT, INSERT, UPDATE, DELETE ON app.bank_transaction TO app_user;

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.bank_import_profile
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.bank_statement
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.bank_transaction
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TABLE app.bank_transaction;
DROP FUNCTION app.guard_bank_transaction();
DROP TABLE app.bank_statement;
DROP TABLE app.bank_import_profile;
