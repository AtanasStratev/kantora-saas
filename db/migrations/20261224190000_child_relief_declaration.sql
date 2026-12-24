-- migrate:up

-- Advance use of the reliefs for children in 2026 (ЗДБРБ за 2026 г., ДВ бр. 69/2026, ПЗР § 3,
-- ал. 4–8; docs/legal/payroll/ZDBRB-2026-DV69-kik-info.txt). The employee chooses it once, with
-- a written declaration to the employer (ал. 5); the monthly tax base is lowered from the month
-- of the declaration, up to its size (ал. 6–7). One declaration per person and year.

CREATE TABLE app.child_relief_declaration (
  office_id         uuid NOT NULL,
  company_id        uuid NOT NULL,
  employee_id       uuid NOT NULL,
  year              integer NOT NULL CHECK (year BETWEEN 2026 AND 2100),
  declared_on       date NOT NULL,
  children          integer NOT NULL CHECK (children BETWEEN 0 AND 3),
  disabled_children integer NOT NULL CHECK (disabled_children BETWEEN 0 AND 9),
  created_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id, employee_id, year),
  CHECK (extract(year FROM declared_on) = year),
  CHECK (children + disabled_children > 0),
  FOREIGN KEY (office_id, company_id, employee_id)
    REFERENCES app.employee (office_id, company_id, id) ON DELETE RESTRICT
);

ALTER TABLE app.child_relief_declaration ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY child_relief_declaration_select ON app.child_relief_declaration FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_payroll()));
CREATE POLICY child_relief_declaration_insert ON app.child_relief_declaration FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_edit_payroll()));
CREATE POLICY child_relief_declaration_update ON app.child_relief_declaration FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_edit_payroll()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_edit_payroll()));
CREATE POLICY child_relief_declaration_delete ON app.child_relief_declaration FOR DELETE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_edit_payroll()));
GRANT SELECT, INSERT, UPDATE, DELETE ON app.child_relief_declaration TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.child_relief_declaration
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

DO $$
DECLARE
  zdbrb constant text := 'https://kik-info.com/normativna-baza/darzhaven-vestnik/2026/69/';
BEGIN
  PERFORM set_config('app.system_actor', 'migration:child-relief-2026', true);
  INSERT INTO app.legal_parameter (key, value_numeric, value_json, valid_from, valid_to, source_url, source_ref, verified_at)
  VALUES
    ('tax_relief_children_monthly', NULL, '{"one": "255.65", "two": "511.29", "three": "766.94", "disabledChild": "511.29"}'::jsonb,
     DATE '2026-01-01', DATE '2026-12-31', zdbrb,
     'ЗДБРБ за 2026 г., ПЗР § 3, ал. 4: намаляване на месечната данъчна основа с 255,65 евро за едно, 511,29 евро за две, 766,94 евро за три и повече ненавършили пълнолетие деца и 511,29 евро за дете с 50 и над 50 на сто увреждане; docs/legal/payroll/ZDBRB-2026-DV69-kik-info.txt',
     DATE '2026-12-24');
END $$;

-- migrate:down

DO $$
BEGIN
  PERFORM set_config('app.system_actor', 'migration:child-relief-2026', true);
  DELETE FROM app.legal_parameter WHERE key = 'tax_relief_children_monthly' AND valid_from = DATE '2026-01-01';
END $$;
DROP TABLE app.child_relief_declaration;
