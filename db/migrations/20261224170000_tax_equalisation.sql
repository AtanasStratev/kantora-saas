-- migrate:up
-- Annual tax equalisation by the employer (ЗДДФЛ, чл. 49; ADR-0051). Per company and year, in
-- versions like the payroll register (ADR-0049): a draft is recalculated, the approved version
-- does not change, a correction is a new version with a reason. It is done in January of the
-- next year, so a locked January of that year refuses every change. The per-person data is
-- encrypted; the posting amounts are totals (ADR-0050).

-- Rates of the reliefs, ЗДДФЛ in docs/legal/payroll/ZDDFL-lex-bg-2026-12-18.txt (чл. 19 and 22
-- are not changed by ДВ бр. 110/2026). The fixed amounts of чл. 18, 22в and 22г for 2026 are
-- not in that text (it is the version from 01.01.2027): no rows, the reliefs are refused.
DO $$
DECLARE
  zddfl constant text := 'https://lex.bg/laws/ldoc/2135538631';
  src constant text := '; docs/legal/payroll/ZDDFL-lex-bg-2026-12-18.txt';
  v constant date := DATE '2026-12-24';
BEGIN
  PERFORM set_config('app.system_actor', 'migration:tax-equalisation', true);
  INSERT INTO app.legal_parameter (key, value_numeric, value_json, valid_from, valid_to, source_url, source_ref, verified_at)
  VALUES
    ('tax_relief_voluntary_percent', 10, NULL, DATE '2026-01-01', NULL, zddfl,
     'ЗДДФЛ, чл. 19, ал. 1: лични вноски за доброволно пенсионно осигуряване до 10 на сто, за доброволно здравно осигуряване и застраховки „Живот“ до 10 на сто от сумата от годишните данъчни основи' || src, v),
    ('tax_relief_donation_general_percent', 5, NULL, DATE '2026-01-01', NULL, zddfl,
     'ЗДДФЛ, чл. 22, ал. 1, т. 1: дарения до 5 на сто' || src, v),
    ('tax_relief_donation_culture_percent', 15, NULL, DATE '2026-01-01', NULL, zddfl,
     'ЗДДФЛ, чл. 22, ал. 1, т. 2: до 15 на сто за дарение за културата' || src, v),
    ('tax_relief_donation_health_fund_percent', 50, NULL, DATE '2026-01-01', NULL, zddfl,
     'ЗДДФЛ, чл. 22, ал. 1, т. 3: до 50 на сто в полза на НЗОК (лечение на деца) и/или Център за асистирана репродукция' || src, v),
    ('tax_relief_donation_total_percent', 65, NULL, DATE '2026-01-01', NULL, zddfl,
     'ЗДДФЛ, чл. 22, ал. 2: общо до 65 на сто от сумата от годишните данъчни основи' || src, v);
END $$;

CREATE TABLE app.tax_equalisation (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id    uuid NOT NULL,
  company_id   uuid NOT NULL,
  year         integer NOT NULL CHECK (year BETWEEN 2026 AND 2100),
  version      integer NOT NULL CHECK (version >= 1),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'superseded')),
  reason       text NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  calculated_at timestamptz NOT NULL DEFAULT now(),
  approved_at  timestamptz,
  approved_by  uuid REFERENCES app.users (id),
  -- Totals for the ledger (withheld from / refunded to the people), set at approval.
  posting      jsonb,
  entry_id     uuid,
  reversal_entry_id uuid,
  UNIQUE (office_id, company_id, id),
  UNIQUE (company_id, year, version),
  CHECK ((status = 'draft') = (approved_at IS NULL)),
  CHECK (status = 'draft' OR posting IS NOT NULL),
  CHECK (entry_id IS NULL OR status <> 'draft'),
  CHECK (reversal_entry_id IS NULL OR entry_id IS NOT NULL),
  CHECK (version = 1 OR length(trim(reason)) > 0),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, entry_id) REFERENCES app.journal_entry (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, reversal_entry_id) REFERENCES app.journal_entry (office_id, company_id, id)
);
CREATE UNIQUE INDEX tax_equalisation_one_draft ON app.tax_equalisation (company_id, year)
  WHERE status = 'draft';
CREATE UNIQUE INDEX tax_equalisation_one_approved ON app.tax_equalisation (company_id, year)
  WHERE status = 'approved';

CREATE TABLE app.tax_equalisation_line (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id    uuid NOT NULL,
  company_id   uuid NOT NULL,
  equalisation_id uuid NOT NULL,
  employee_id  uuid NOT NULL,
  position     integer NOT NULL CHECK (position >= 1),
  data_enc     text NOT NULL CHECK (data_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  UNIQUE (equalisation_id, position),
  UNIQUE (equalisation_id, employee_id),
  FOREIGN KEY (office_id, company_id, equalisation_id)
    REFERENCES app.tax_equalisation (office_id, company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (office_id, company_id, employee_id)
    REFERENCES app.employee (office_id, company_id, id) ON DELETE RESTRICT
);

-- What each person gave the employer for the year (certificate of another employer, reliefs).
CREATE TABLE app.tax_equalisation_input (
  office_id    uuid NOT NULL,
  company_id   uuid NOT NULL,
  year         integer NOT NULL CHECK (year BETWEEN 2026 AND 2100),
  employee_id  uuid NOT NULL,
  data_enc     text NOT NULL CHECK (data_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, year, employee_id),
  FOREIGN KEY (office_id, company_id, employee_id)
    REFERENCES app.employee (office_id, company_id, id) ON DELETE RESTRICT
);

CREATE FUNCTION app.check_tax_equalisation() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  r app.tax_equalisation;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  IF TG_OP = 'DELETE' THEN
    IF app.payroll_month_locked(r.company_id, r.year + 1, 1) THEN
      RAISE EXCEPTION 'Периодът е заключен: изравняването не може да се променя.' USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Одобрено изравняване не се изтрива; поправката е нова версия.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF app.payroll_month_locked(r.company_id, r.year + 1, 1) THEN
      RAISE EXCEPTION 'Периодът е заключен: изравняването не може да се променя.' USING ERRCODE = '23514';
    END IF;
    IF NEW.status <> 'draft' OR NEW.posting IS NOT NULL OR NEW.entry_id IS NOT NULL THEN
      RAISE EXCEPTION 'Новото изравняване е чернова.' USING ERRCODE = '23514';
    END IF;
    IF NEW.version <> coalesce((SELECT max(version) FROM app.tax_equalisation
                                WHERE company_id = NEW.company_id AND year = NEW.year), 0) + 1 THEN
      RAISE EXCEPTION 'Грешен номер на версията.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.office_id, NEW.company_id, NEW.year, NEW.version)
     IS DISTINCT FROM (OLD.office_id, OLD.company_id, OLD.year, OLD.version) THEN
    RAISE EXCEPTION 'Годината и версията на изравняването не се променят.' USING ERRCODE = '23514';
  END IF;
  IF (OLD.entry_id IS NOT NULL AND NEW.entry_id IS DISTINCT FROM OLD.entry_id)
     OR (OLD.reversal_entry_id IS NOT NULL AND NEW.reversal_entry_id IS DISTINCT FROM OLD.reversal_entry_id) THEN
    RAISE EXCEPTION 'Статията на изравняването не се подменя; поправката е сторно.' USING ERRCODE = '23514';
  END IF;
  IF NEW.reversal_entry_id IS NOT NULL AND OLD.reversal_entry_id IS NULL AND NEW.status <> 'superseded' THEN
    RAISE EXCEPTION 'Сторнира се само статията на заменено изравняване.' USING ERRCODE = '23514';
  END IF;
  IF (NEW.status, NEW.reason, NEW.calculated_at, NEW.approved_at, NEW.approved_by, NEW.posting)
     IS NOT DISTINCT FROM (OLD.status, OLD.reason, OLD.calculated_at, OLD.approved_at, OLD.approved_by, OLD.posting) THEN
    RETURN NEW; -- only the entry columns changed
  END IF;
  IF NOT app.can_edit_payroll() THEN
    RAISE EXCEPTION 'Нямате право да променяте данните за ТРЗ.' USING ERRCODE = '42501';
  END IF;
  IF app.payroll_month_locked(r.company_id, r.year + 1, 1) THEN
    RAISE EXCEPTION 'Периодът е заключен: изравняването не може да се променя.' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'superseded'
     OR (OLD.status = 'approved' AND NOT (NEW.status = 'superseded'
         AND (NEW.approved_at, NEW.approved_by, NEW.reason, NEW.calculated_at, NEW.posting)
             IS NOT DISTINCT FROM (OLD.approved_at, OLD.approved_by, OLD.reason, OLD.calculated_at, OLD.posting))) THEN
    RAISE EXCEPTION 'Одобрено изравняване не се променя; поправката е нова версия.' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'superseded' THEN
    RAISE EXCEPTION 'Черновата не може да бъде заменена.' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'draft' AND NEW.posting IS NOT NULL THEN
    RAISE EXCEPTION 'Сумите за осчетоводяване се записват при одобрението.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_tax_equalisation BEFORE INSERT OR UPDATE OR DELETE ON app.tax_equalisation
  FOR EACH ROW EXECUTE FUNCTION app.check_tax_equalisation();

-- Lines change only while their version is a draft (the cascade of a draft's delete included).
CREATE FUNCTION app.check_tax_equalisation_line() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  s text;
BEGIN
  SELECT status INTO s FROM app.tax_equalisation
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.equalisation_id ELSE NEW.equalisation_id END;
  IF s IS NOT NULL AND s <> 'draft' THEN
    RAISE EXCEPTION 'Одобрено изравняване не се променя; поправката е нова версия.' USING ERRCODE = '23514';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER check_tax_equalisation_line BEFORE INSERT OR UPDATE OR DELETE ON app.tax_equalisation_line
  FOR EACH ROW EXECUTE FUNCTION app.check_tax_equalisation_line();

CREATE FUNCTION app.check_tax_equalisation_input() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  r record;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  IF app.payroll_month_locked(r.company_id, r.year + 1, 1) THEN
    RAISE EXCEPTION 'Периодът е заключен: данните за изравняването не се променят.' USING ERRCODE = '23514';
  END IF;
  RETURN r;
END $$;
CREATE TRIGGER check_tax_equalisation_input BEFORE INSERT OR UPDATE OR DELETE ON app.tax_equalisation_input
  FOR EACH ROW EXECUTE FUNCTION app.check_tax_equalisation_input();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['tax_equalisation', 'tax_equalisation_line', 'tax_equalisation_input'] LOOP
    EXECUTE format('ALTER TABLE app.%I ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR SELECT TO app_user
      USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
             AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
             AND (SELECT app.can_view_payroll()))$p$, t || '_select', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR INSERT TO app_user
      WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
                  AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
                  AND (SELECT app.can_edit_payroll()))$p$, t || '_insert', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR UPDATE TO app_user
      USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
             AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
             AND (SELECT app.can_edit_payroll()))
      WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
                  AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
                  AND (SELECT app.can_edit_payroll()))$p$, t || '_update', t);
    EXECUTE format($p$CREATE POLICY %I ON app.%I FOR DELETE TO app_user
      USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
             AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
             AND (SELECT app.can_edit_payroll()))$p$, t || '_delete', t);
    EXECUTE format('GRANT SELECT, INSERT, UPDATE, DELETE ON app.%I TO app_user', t);
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.%I
      FOR EACH ROW EXECUTE FUNCTION app.audit_row()', t);
  END LOOP;
END $$;

-- Accountants post the approved version (ADR-0050): they see the versions, not the lines.
CREATE POLICY tax_equalisation_select_accounting ON app.tax_equalisation FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()));
CREATE POLICY tax_equalisation_update_accounting ON app.tax_equalisation FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id()));

-- migrate:down

DROP TABLE app.tax_equalisation_input;
DROP TABLE app.tax_equalisation_line;
DROP TABLE app.tax_equalisation;
DROP FUNCTION app.check_tax_equalisation_input();
DROP FUNCTION app.check_tax_equalisation_line();
DROP FUNCTION app.check_tax_equalisation();
DO $$
BEGIN
  PERFORM set_config('app.system_actor', 'migration:tax-equalisation', true);
  DELETE FROM app.legal_parameter
   WHERE key IN ('tax_relief_voluntary_percent', 'tax_relief_donation_general_percent',
                 'tax_relief_donation_culture_percent', 'tax_relief_donation_health_fund_percent',
                 'tax_relief_donation_total_percent');
END $$;
