-- migrate:up
-- Payroll register by company and month, in versions (ADR-0049). A draft is calculated and
-- recalculated; once approved it never changes. A correction is a new version: when it is
-- approved, the previous one is superseded. The slips hold the calculation as encrypted JSON
-- (wages are encrypted at field level, CLAUDE.md rule 7). Nothing is created, recalculated or
-- approved for a month whose accounting period is locked.

CREATE TABLE app.payroll_run (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id    uuid NOT NULL,
  company_id   uuid NOT NULL,
  year         integer NOT NULL CHECK (year BETWEEN 2026 AND 2100),
  month        integer NOT NULL CHECK (month BETWEEN 1 AND 12),
  version      integer NOT NULL CHECK (version >= 1),
  status       text NOT NULL DEFAULT 'draft' CHECK (status IN ('draft', 'approved', 'superseded')),
  reason       text NOT NULL DEFAULT '' CHECK (length(reason) <= 300),
  calculated_at timestamptz NOT NULL DEFAULT now(),
  approved_at  timestamptz,
  approved_by  uuid REFERENCES app.users (id),
  UNIQUE (office_id, company_id, id),
  UNIQUE (company_id, year, month, version),
  CHECK ((status = 'draft') = (approved_at IS NULL)),
  CHECK (version = 1 OR length(trim(reason)) > 0),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT
);
-- At most one draft and one approved version per month.
CREATE UNIQUE INDEX payroll_run_one_draft ON app.payroll_run (company_id, year, month)
  WHERE status = 'draft';
CREATE UNIQUE INDEX payroll_run_one_approved ON app.payroll_run (company_id, year, month)
  WHERE status = 'approved';

CREATE TABLE app.payroll_slip (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id    uuid NOT NULL,
  company_id   uuid NOT NULL,
  run_id       uuid NOT NULL,
  employee_id  uuid NOT NULL,
  contract_id  uuid,
  kind         text NOT NULL CHECK (kind IN ('labor', 'civil')),
  position     integer NOT NULL CHECK (position >= 1),
  data_enc     text NOT NULL CHECK (data_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  UNIQUE (run_id, position),
  CHECK ((kind = 'labor') = (contract_id IS NOT NULL)),
  FOREIGN KEY (office_id, company_id, run_id)
    REFERENCES app.payroll_run (office_id, company_id, id) ON DELETE CASCADE,
  FOREIGN KEY (office_id, company_id, employee_id)
    REFERENCES app.employee (office_id, company_id, id) ON DELETE RESTRICT
);
CREATE INDEX payroll_slip_run ON app.payroll_slip (run_id);

CREATE FUNCTION app.payroll_month_locked(p_company uuid, p_year int, p_month int) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT EXISTS (SELECT 1 FROM app.period p
                 WHERE p.company_id = p_company AND p.locked_at IS NOT NULL
                   AND make_date(p_year, p_month, 1) BETWEEN p.start_date AND p.end_date)
$$;

-- Runs: an approved or superseded version is final (only approved → superseded); a version
-- number follows the last; nothing changes in a locked month.
CREATE FUNCTION app.check_payroll_run() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  r app.payroll_run;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  IF app.payroll_month_locked(r.company_id, r.year, r.month) THEN
    RAISE EXCEPTION 'Периодът е заключен: ведомостта не може да се променя.' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'DELETE' THEN
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Одобрена ведомост не се изтрива; поправката е нова версия.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'draft' THEN
      RAISE EXCEPTION 'Новата ведомост е чернова.' USING ERRCODE = '23514';
    END IF;
    IF NEW.version <> coalesce((SELECT max(version) FROM app.payroll_run
                                WHERE company_id = NEW.company_id AND year = NEW.year
                                  AND month = NEW.month), 0) + 1 THEN
      RAISE EXCEPTION 'Грешен номер на версията.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF (NEW.office_id, NEW.company_id, NEW.year, NEW.month, NEW.version)
     IS DISTINCT FROM (OLD.office_id, OLD.company_id, OLD.year, OLD.month, OLD.version) THEN
    RAISE EXCEPTION 'Месецът и версията на ведомостта не се променят.' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'superseded'
     OR (OLD.status = 'approved' AND NOT (NEW.status = 'superseded'
         AND (NEW.approved_at, NEW.approved_by, NEW.reason, NEW.calculated_at)
             IS NOT DISTINCT FROM (OLD.approved_at, OLD.approved_by, OLD.reason, OLD.calculated_at))) THEN
    RAISE EXCEPTION 'Одобрена ведомост не се променя; поправката е нова версия.' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'superseded' THEN
    RAISE EXCEPTION 'Черновата не може да бъде заменена.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_payroll_run BEFORE INSERT OR UPDATE OR DELETE ON app.payroll_run
  FOR EACH ROW EXECUTE FUNCTION app.check_payroll_run();

-- Slips change only while their run is a draft.
CREATE FUNCTION app.check_payroll_slip() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  s text;
BEGIN
  SELECT status INTO s FROM app.payroll_run
   WHERE id = CASE WHEN TG_OP = 'DELETE' THEN OLD.run_id ELSE NEW.run_id END;
  -- A draft run deleted with its slips (ON DELETE CASCADE) is already checked on the run.
  IF s IS NOT NULL AND s <> 'draft' THEN
    RAISE EXCEPTION 'Фишовете на одобрена ведомост не се променят.' USING ERRCODE = '23514';
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END $$;
CREATE TRIGGER check_payroll_slip BEFORE INSERT OR UPDATE OR DELETE ON app.payroll_slip
  FOR EACH ROW EXECUTE FUNCTION app.check_payroll_slip();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['payroll_run', 'payroll_slip'] LOOP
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

-- migrate:down

DROP TABLE app.payroll_slip;
DROP TABLE app.payroll_run;
DROP FUNCTION app.check_payroll_slip();
DROP FUNCTION app.check_payroll_run();
DROP FUNCTION app.payroll_month_locked(uuid, int, int);
