-- migrate:up
-- Posting the payroll register (ADR-0050). The accounts are chosen per company (the chart is
-- data). At approval the register keeps the amounts of its entry by role (`posting`: sums
-- over all slips, no personal data); an accountant with posting rights posts them as one
-- entry, and when a correction supersedes a version, reverses its entry. Accountants see
-- the registers (not the slips) for that; payroll users see whether a version is posted.

CREATE TABLE app.payroll_posting_setting (
  office_id                uuid NOT NULL,
  company_id               uuid NOT NULL,
  labor_expense_id         uuid,
  sick_expense_id          uuid,
  civil_expense_id         uuid,
  contribution_expense_id  uuid,
  personnel_payable_id     uuid,
  civil_payable_id         uuid,
  doo_payable_id           uuid,
  upf_payable_id           uuid,
  health_payable_id        uuid,
  tax_payable_id           uuid,
  PRIMARY KEY (company_id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, labor_expense_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, sick_expense_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, civil_expense_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, contribution_expense_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, personnel_payable_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, civil_payable_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, doo_payable_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, upf_payable_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, health_payable_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, tax_payable_id) REFERENCES app.account (office_id, company_id, id)
);
ALTER TABLE app.payroll_posting_setting ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY payroll_posting_setting_select ON app.payroll_posting_setting FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND ((SELECT app.can_view_accounting()) OR (SELECT app.can_view_payroll())));
CREATE POLICY payroll_posting_setting_insert ON app.payroll_posting_setting FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));
CREATE POLICY payroll_posting_setting_update ON app.payroll_posting_setting FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));
GRANT SELECT, INSERT, UPDATE ON app.payroll_posting_setting TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.payroll_posting_setting
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

ALTER TABLE app.payroll_run
  ADD COLUMN posting jsonb,
  ADD COLUMN entry_id uuid,
  ADD COLUMN reversal_entry_id uuid,
  ADD CONSTRAINT payroll_run_entry_fk FOREIGN KEY (office_id, company_id, entry_id)
    REFERENCES app.journal_entry (office_id, company_id, id),
  ADD CONSTRAINT payroll_run_reversal_fk FOREIGN KEY (office_id, company_id, reversal_entry_id)
    REFERENCES app.journal_entry (office_id, company_id, id),
  ADD CONSTRAINT payroll_run_posting_check CHECK (status = 'draft' OR posting IS NOT NULL) NOT VALID,
  ADD CONSTRAINT payroll_run_entry_check CHECK (entry_id IS NULL OR status <> 'draft'),
  ADD CONSTRAINT payroll_run_reversal_check CHECK (reversal_entry_id IS NULL OR entry_id IS NOT NULL);
-- NOT VALID: versions approved before this migration (step 7, test data only; nothing is in
-- production) have no posting amounts. The check applies to every new or changed row.

CREATE POLICY payroll_run_select_accounting ON app.payroll_run FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()));
CREATE POLICY payroll_run_update_accounting ON app.payroll_run FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id()));

CREATE OR REPLACE FUNCTION app.check_payroll_run() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  r app.payroll_run;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  IF TG_OP = 'DELETE' THEN
    IF app.payroll_month_locked(r.company_id, r.year, r.month) THEN
      RAISE EXCEPTION 'Периодът е заключен: ведомостта не може да се променя.' USING ERRCODE = '23514';
    END IF;
    IF OLD.status <> 'draft' THEN
      RAISE EXCEPTION 'Одобрена ведомост не се изтрива; поправката е нова версия.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF app.payroll_month_locked(r.company_id, r.year, r.month) THEN
      RAISE EXCEPTION 'Периодът е заключен: ведомостта не може да се променя.' USING ERRCODE = '23514';
    END IF;
    IF NEW.status <> 'draft' OR NEW.posting IS NOT NULL OR NEW.entry_id IS NOT NULL THEN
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
  -- The entry and its reversal: set once each, by whoever posts (the ledger's own triggers
  -- check the period, Dt = Кт and the rights to post).
  IF (OLD.entry_id IS NOT NULL AND NEW.entry_id IS DISTINCT FROM OLD.entry_id)
     OR (OLD.reversal_entry_id IS NOT NULL AND NEW.reversal_entry_id IS DISTINCT FROM OLD.reversal_entry_id) THEN
    RAISE EXCEPTION 'Статията на ведомостта не се подменя; поправката е сторно.' USING ERRCODE = '23514';
  END IF;
  IF NEW.reversal_entry_id IS NOT NULL AND OLD.reversal_entry_id IS NULL AND NEW.status <> 'superseded' THEN
    RAISE EXCEPTION 'Сторнира се само статията на заменена ведомост.' USING ERRCODE = '23514';
  END IF;
  IF (NEW.status, NEW.reason, NEW.calculated_at, NEW.approved_at, NEW.approved_by, NEW.posting)
     IS NOT DISTINCT FROM (OLD.status, OLD.reason, OLD.calculated_at, OLD.approved_at, OLD.approved_by, OLD.posting) THEN
    RETURN NEW; -- only the entry columns changed
  END IF;
  IF NOT app.can_edit_payroll() THEN
    RAISE EXCEPTION 'Нямате право да променяте данните за ТРЗ.' USING ERRCODE = '42501';
  END IF;
  IF app.payroll_month_locked(r.company_id, r.year, r.month) THEN
    RAISE EXCEPTION 'Периодът е заключен: ведомостта не може да се променя.' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'superseded'
     OR (OLD.status = 'approved' AND NOT (NEW.status = 'superseded'
         AND (NEW.approved_at, NEW.approved_by, NEW.reason, NEW.calculated_at, NEW.posting)
             IS NOT DISTINCT FROM (OLD.approved_at, OLD.approved_by, OLD.reason, OLD.calculated_at, OLD.posting))) THEN
    RAISE EXCEPTION 'Одобрена ведомост не се променя; поправката е нова версия.' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'superseded' THEN
    RAISE EXCEPTION 'Черновата не може да бъде заменена.' USING ERRCODE = '23514';
  END IF;
  IF OLD.status = 'draft' AND NEW.status = 'draft' AND NEW.posting IS NOT NULL THEN
    RAISE EXCEPTION 'Сумите за осчетоводяване се записват при одобрението.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;

-- migrate:down

CREATE OR REPLACE FUNCTION app.check_payroll_run() RETURNS trigger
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

DROP POLICY payroll_run_update_accounting ON app.payroll_run;
DROP POLICY payroll_run_select_accounting ON app.payroll_run;
ALTER TABLE app.payroll_run
  DROP CONSTRAINT payroll_run_reversal_check,
  DROP CONSTRAINT payroll_run_entry_check,
  DROP CONSTRAINT payroll_run_posting_check,
  DROP COLUMN reversal_entry_id,
  DROP COLUMN entry_id,
  DROP COLUMN posting;
DROP TABLE app.payroll_posting_setting;
