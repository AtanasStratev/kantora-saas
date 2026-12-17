-- migrate:up
-- ============================================================================
-- Годишно приключване на приходите и разходите (docs/phase6-plan.md step 3, ADR-0038).
--   * account.closes_at_year_end: the accounts whose balance is closed to the result at the
--     end of the year (revenue and expense accounts). The accountant marks them; there are
--     no account numbers in the code.
--   * year_end_close: one posted entry dated the last day of the fiscal year that brings
--     every marked account (per position: counterparty, document, cost object) to zero
--     against result_account_id (Кт for a profit, Дт for a loss).
--   * Undone by reversing the entry; a close whose entry is reversed no longer counts. A
--     year has at most one live close.
--   * The closing entry reverses balances built from many entries, so the analytic
--     requirements of today's chart are not checked against it (like the BGN → EUR
--     conversion, ADR-0016): every line keeps the analytics of its position.
-- ============================================================================
ALTER TABLE app.account ADD COLUMN closes_at_year_end boolean NOT NULL DEFAULT false;

CREATE TABLE app.year_end_close (
  office_id         uuid NOT NULL,
  company_id        uuid NOT NULL,
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  fiscal_year_id    uuid NOT NULL,
  result_account_id uuid NOT NULL,
  entry_id          uuid NOT NULL UNIQUE,
  created_by        uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, result_account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, entry_id) REFERENCES app.journal_entry (office_id, company_id, id)
);
CREATE INDEX year_end_close_year_idx ON app.year_end_close (company_id, fiscal_year_id);
ALTER TABLE app.year_end_close ADD FOREIGN KEY (fiscal_year_id) REFERENCES app.fiscal_year (id);

CREATE FUNCTION app.guard_year_end_close() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  e app.journal_entry%ROWTYPE;
  fy app.fiscal_year%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('year_end_close'), hashtext(NEW.company_id::text));
  SELECT * INTO e FROM app.journal_entry WHERE id = NEW.entry_id;
  SELECT * INTO fy FROM app.fiscal_year WHERE id = NEW.fiscal_year_id;
  IF fy.company_id IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'Годината не е на тази фирма.' USING ERRCODE = '23514';
  END IF;
  IF e.entry_date <> fy.end_date OR e.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'Приключването е статия към последния ден на годината.' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM app.year_end_close y
              WHERE y.fiscal_year_id = NEW.fiscal_year_id
                AND app.depreciation_run_is_live(y.entry_id)) THEN
    RAISE EXCEPTION 'Годината вече е приключена: за ново приключване първо отменете старото.'
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT ON app.year_end_close
  FOR EACH ROW EXECUTE FUNCTION app.guard_year_end_close();

ALTER TABLE app.year_end_close ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY year_end_close_select ON app.year_end_close FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY year_end_close_insert ON app.year_end_close FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));
GRANT SELECT, INSERT ON app.year_end_close TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.year_end_close
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

CREATE OR REPLACE FUNCTION app.check_entry_analytics() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  e app.journal_entry%ROWTYPE;
  bad record;
BEGIN
  SELECT * INTO e FROM app.journal_entry WHERE id = NEW.id;
  IF e.status IS DISTINCT FROM 'posted' OR e.reverses_entry_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM app.euro_conversion_run WHERE entry_id = NEW.id)
     OR EXISTS (SELECT 1 FROM app.year_end_close WHERE entry_id = NEW.id) THEN
    RETURN NULL;
  END IF;
  SELECT l.line_no, a.code,
         a.needs_counterparty AND l.counterparty_id IS NULL AS no_cp,
         a.needs_document AND l.document_number IS NULL AS no_doc,
         a.needs_cost_object AND l.cost_object_id IS NULL AS no_obj
    INTO bad
    FROM app.journal_line l JOIN app.account a ON a.id = l.account_id
   WHERE l.entry_id = NEW.id
     AND ((a.needs_counterparty AND l.counterparty_id IS NULL)
       OR (a.needs_document AND l.document_number IS NULL)
       OR (a.needs_cost_object AND l.cost_object_id IS NULL))
   ORDER BY l.line_no LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Ред %: сметка % изисква %. Статията не е осчетоводена.', bad.line_no, bad.code,
      CASE WHEN bad.no_cp THEN 'контрагент' WHEN bad.no_doc THEN 'документ' ELSE 'обект' END
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;

-- migrate:down

CREATE OR REPLACE FUNCTION app.check_entry_analytics() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  e app.journal_entry%ROWTYPE;
  bad record;
BEGIN
  SELECT * INTO e FROM app.journal_entry WHERE id = NEW.id;
  IF e.status IS DISTINCT FROM 'posted' OR e.reverses_entry_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM app.euro_conversion_run WHERE entry_id = NEW.id) THEN
    RETURN NULL;
  END IF;
  SELECT l.line_no, a.code,
         a.needs_counterparty AND l.counterparty_id IS NULL AS no_cp,
         a.needs_document AND l.document_number IS NULL AS no_doc,
         a.needs_cost_object AND l.cost_object_id IS NULL AS no_obj
    INTO bad
    FROM app.journal_line l JOIN app.account a ON a.id = l.account_id
   WHERE l.entry_id = NEW.id
     AND ((a.needs_counterparty AND l.counterparty_id IS NULL)
       OR (a.needs_document AND l.document_number IS NULL)
       OR (a.needs_cost_object AND l.cost_object_id IS NULL))
   ORDER BY l.line_no LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Ред %: сметка % изисква %. Статията не е осчетоводена.', bad.line_no, bad.code,
      CASE WHEN bad.no_cp THEN 'контрагент' WHEN bad.no_doc THEN 'документ' ELSE 'обект' END
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;
DROP TABLE app.year_end_close;
DROP FUNCTION app.guard_year_end_close();
ALTER TABLE app.account DROP COLUMN closes_at_year_end;
