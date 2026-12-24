-- migrate:up

-- ============================================================================
-- Payroll calculation inputs (ADR-0046):
-- 1. The seniority supplement agreed in the contract (НСОРЗ, чл. 12): a percentage of the
--    base salary, kept with each version of the terms. Not encrypted: it is not a wage
--    amount and is meaningless without the encrypted salary.
-- 2. The company's payroll settings: the row of its main economic activity in the budget
--    law's table of minimum insurable incomes (ЗБДОО, приложение № 1, забележка 3; Н-13,
--    т. 12.3 uses the same row number) and its КИД-2025 division for the work-accident rate
--    (ЗБДОО, чл. 14, приложение № 2). The row is checked against the table of the month at
--    calculation time, because the table is data with dates.
-- ============================================================================
ALTER TABLE app.contract_term
  ADD COLUMN seniority_percent numeric(5,2) NOT NULL DEFAULT 0
    CHECK (seniority_percent >= 0 AND seniority_percent <= 100);

CREATE TABLE app.payroll_setting (
  office_id    uuid NOT NULL,
  company_id   uuid NOT NULL,
  activity_row integer NOT NULL CHECK (activity_row BETWEEN 1 AND 999),
  kid_division text NOT NULL CHECK (kid_division ~ '^[0-9]{2}$'),
  updated_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (office_id, company_id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT
);

ALTER TABLE app.payroll_setting ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY payroll_setting_select ON app.payroll_setting FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_payroll()));
CREATE POLICY payroll_setting_insert ON app.payroll_setting FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_edit_payroll()));
CREATE POLICY payroll_setting_update ON app.payroll_setting FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_edit_payroll()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_edit_payroll()));
GRANT SELECT, INSERT, UPDATE ON app.payroll_setting TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.payroll_setting
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TABLE app.payroll_setting;
ALTER TABLE app.contract_term DROP COLUMN seniority_percent;
