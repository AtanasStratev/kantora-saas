-- migrate:up
-- ============================================================================
-- Подаденият ГФО за предходната година като сравнителна информация
-- (docs/phase6-plan.md step 9, ADR-0043).
--   * fs_prior: the article amounts of the filed balance sheet and income statement of
--     `year`, for one pair of templates, as the accountant imported them (units or
--     thousands), in the currency of that year: leva up to 2025, euro from 2026 (ЗВЕРБ).
--     Totals are not stored: they are evaluated from the articles like any column.
--   * Used for the comparative column of `year + 1` instead of the ledger of `year`.
--   * Not ledger data: a new import replaces the old one (delete + insert); every change is
--     in the audit log.
-- ============================================================================
CREATE TABLE app.fs_prior (
  office_id        uuid NOT NULL,
  company_id       uuid NOT NULL,
  id               uuid NOT NULL DEFAULT gen_random_uuid(),
  year             integer NOT NULL CHECK (year BETWEEN 2000 AND 2100),
  balance_template text NOT NULL REFERENCES app.fs_template (code),
  income_template  text NOT NULL REFERENCES app.fs_template (code),
  currency         char(3) NOT NULL CHECK (currency IN ('BGN', 'EUR')),
  unit             text NOT NULL CHECK (unit IN ('units', 'thousands')),
  amounts          jsonb NOT NULL CHECK (jsonb_typeof(amounts) = 'object'),
  file_name        text NOT NULL CHECK (length(file_name) BETWEEN 1 AND 255),
  created_by       uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at       timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (company_id, year, balance_template),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  -- The euro is the currency of the books from 01.01.2026 (ЗВЕРБ; CLAUDE.md, rule 2).
  CHECK ((year <= 2025) = (currency = 'BGN'))
);

-- Only article lines of the two templates, with amounts of at most 2 decimals.
CREATE FUNCTION app.guard_fs_prior() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  k text;
  v jsonb;
BEGIN
  IF NOT EXISTS (SELECT 1 FROM app.fs_template WHERE code = NEW.balance_template AND statement = 'balance')
     OR NOT EXISTS (SELECT 1 FROM app.fs_template WHERE code = NEW.income_template AND statement = 'income') THEN
    RAISE EXCEPTION 'Формите на баланса и на отчета за приходите и разходите не съвпадат.'
      USING ERRCODE = '23514';
  END IF;
  FOR k, v IN SELECT * FROM jsonb_each(NEW.amounts) LOOP
    IF NOT EXISTS (SELECT 1 FROM app.fs_line
                    WHERE template_code IN (NEW.balance_template, NEW.income_template)
                      AND code = k AND kind = 'item') THEN
      RAISE EXCEPTION 'Ред % не е статия от формата.', k USING ERRCODE = '23514';
    END IF;
    IF jsonb_typeof(v) <> 'string' OR (v #>> '{}') !~ '^-?\d{1,17}(\.\d{1,2})?$' THEN
      RAISE EXCEPTION 'Невалидна сума на ред %.', k USING ERRCODE = '23514';
    END IF;
  END LOOP;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT ON app.fs_prior
  FOR EACH ROW EXECUTE FUNCTION app.guard_fs_prior();

ALTER TABLE app.fs_prior ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY fs_prior_select ON app.fs_prior FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY fs_prior_insert ON app.fs_prior FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_manage_chart()));
CREATE POLICY fs_prior_delete ON app.fs_prior FOR DELETE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_manage_chart()));
GRANT SELECT, INSERT, DELETE ON app.fs_prior TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.fs_prior
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down
DROP TABLE app.fs_prior;
DROP FUNCTION app.guard_fs_prior();
