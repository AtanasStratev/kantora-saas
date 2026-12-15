-- migrate:up

-- ============================================================================
-- Каса (docs/phase4-plan.md step 4, ADR-0025).
--   * cash_desk: a cash desk of the company and the ledger account it posts to (chosen
--     from the chart; no numbers in code). Amounts are in the books' currency of the year.
--   * cash_order: приходен / разходен касов ордер. A primary document by ЗСч чл. 6, ал. 3
--     (docs/legal/accounting): number in Arabic digits only, without gaps per desk, kind
--     and year; date; subject (basis) and amount; the compiler (created_by, чл. 6, ал. 4).
--     The person who paid or received is kept by NAME only: no ЕГН.
--   * A posted order never changes (ЗСч чл. 8: wrong documents are annulled and new ones
--     issued). The only change allowed is posted → annulled, with the reversal entry.
--   * Locked periods are protected by the journal itself: an order in a locked period
--     cannot be posted or annulled.
-- ============================================================================
CREATE TABLE app.cash_desk (
  office_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  account_id  uuid NOT NULL,
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  UNIQUE (company_id, account_id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, account_id) REFERENCES app.account (office_id, company_id, id)
);

CREATE TABLE app.cash_order (
  office_id          uuid NOT NULL,
  company_id         uuid NOT NULL,
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  desk_id            uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('receipt', 'payment')),
  year               integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  number             integer NOT NULL CHECK (number > 0),
  order_date         date NOT NULL,
  person_name        text NOT NULL CHECK (length(trim(person_name)) BETWEEN 1 AND 150),
  counterparty_id    uuid,
  basis              text NOT NULL CHECK (length(trim(basis)) BETWEEN 1 AND 500),
  amount             numeric(19, 2) NOT NULL CHECK (amount > 0),
  contra_account_id  uuid NOT NULL,
  document_number    text CHECK (length(document_number) <= 50),
  document_date      date,
  entry_id           uuid NOT NULL UNIQUE,
  status             text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'annulled')),
  annul_entry_id     uuid UNIQUE,
  created_by         uuid NOT NULL REFERENCES app.users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (desk_id, kind, year, number),
  CHECK (year = extract(year FROM order_date)),
  CHECK ((status = 'annulled') = (annul_entry_id IS NOT NULL)),
  FOREIGN KEY (office_id, company_id, desk_id) REFERENCES app.cash_desk (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, counterparty_id) REFERENCES app.counterparty (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, contra_account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, entry_id) REFERENCES app.journal_entry (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, annul_entry_id) REFERENCES app.journal_entry (office_id, company_id, id)
);
CREATE INDEX cash_order_desk_date_idx ON app.cash_order (desk_id, order_date);

-- Immutability: only posted → annulled with its reversal entry; nothing else changes.
CREATE FUNCTION app.guard_cash_order() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Касовият ордер не се изтрива; анулира се (ЗСч, чл. 8).' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'posted' AND NEW.status = 'annulled' AND NEW.annul_entry_id IS NOT NULL
     AND (to_jsonb(NEW) - 'status' - 'annul_entry_id') = (to_jsonb(OLD) - 'status' - 'annul_entry_id') THEN
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Осчетоводеният касов ордер не се променя; анулира се и се съставя нов (ЗСч, чл. 8).'
    USING ERRCODE = '23514';
END;
$$;
CREATE TRIGGER guard BEFORE UPDATE OR DELETE ON app.cash_order
  FOR EACH ROW EXECUTE FUNCTION app.guard_cash_order();

ALTER TABLE app.cash_desk  ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.cash_order ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;

CREATE POLICY cash_desk_select ON app.cash_desk FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY cash_desk_write ON app.cash_desk FOR ALL TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_manage_chart()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_manage_chart()));

CREATE POLICY cash_order_select ON app.cash_order FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY cash_order_insert ON app.cash_order FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting())
              AND created_by = (SELECT app.current_user_id()));
CREATE POLICY cash_order_update ON app.cash_order FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id()));

GRANT SELECT, INSERT, UPDATE ON app.cash_desk TO app_user;
GRANT SELECT, INSERT, UPDATE ON app.cash_order TO app_user;

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.cash_desk
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.cash_order
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TABLE app.cash_order;
DROP FUNCTION app.guard_cash_order();
DROP TABLE app.cash_desk;
