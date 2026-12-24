-- migrate:up

-- ============================================================================
-- Leave and sick days (docs/phase7-plan.md step 5, ADR-0047).
-- 1. Parameters from the texts in docs/legal/payroll/ (verified 2026-12-24).
-- 2. `absence`: paid annual leave, sick sheets, unpaid leave of a labour contract, with no
--    overlapping days and inside the contract. Rows may be deleted while there is no payroll
--    document (step 7 will lock the months it covers); every change goes to the audit log.
-- 3. `leave_entitlement`: the days of paid annual leave for a year when they differ from
--    the contract's yearly days (for example in proportion to the months, НРВПО, чл. 33).
-- 4. `employment_contract.annual_leave_days`: the yearly days agreed in the contract; NULL
--    means the legal minimum (`annual_leave_min_days`).
-- The sick sheet number is kept; no diagnosis or other medical data is.
-- ============================================================================
DO $$
DECLARE
  kso constant text := 'https://lex.bg/laws/ldoc/1597824512';
  kt constant text := 'https://lex.bg/laws/ldoc/1594373121';
  zbdoo constant text := 'https://www.noi.bg/wp-content/uploads/zbdoo-2026.pdf';
  v constant date := DATE '2026-12-24';
BEGIN
  PERFORM set_config('app.system_actor', 'migration:payroll-absences', true);
  INSERT INTO app.legal_parameter (key, value_numeric, value_json, valid_from, valid_to, source_url, source_ref, verified_at)
  VALUES
    ('min_insurable_income_self_insured', 550.66, NULL, DATE '2026-01-01', DATE '2026-07-31', zbdoo,
     'ЗБДОО 2026, чл. 9, т. 1, буква „б“: минимален месечен размер на осигурителния доход за самоосигуряващите се лица 550,66 евро; основа за здравната вноска при болничен (ЗЗО, чл. 40, ал. 1, т. 5) и неплатен отпуск (т. 1, буква „б“); docs/legal/payroll/ZBDOO-2026-noi-bg.pdf', v),
    ('min_insurable_income_self_insured', 620.20, NULL, DATE '2026-08-01', DATE '2026-12-31', zbdoo,
     'ЗБДОО 2026, чл. 9, т. 2, буква „б“: 620,20 евро; docs/legal/payroll/ZBDOO-2026-noi-bg.pdf', v),
    ('sick_pay_employer_percent', 70, NULL, DATE '2011-01-01', NULL, kso,
     'КСО, чл. 40, ал. 5: „70 на сто от среднодневното брутно възнаграждение за месеца, в който е настъпила временната неработоспособност, но не по-малко от 70 на сто от среднодневното уговорено възнаграждение“; docs/legal/payroll/KSO-lex-bg-2026-12-18.txt', v),
    ('sick_pay_employer_days', 2, NULL, DATE '2024-01-01', NULL, kso,
     'КСО, чл. 40, ал. 5 (изм. ДВ бр. 106 от 2023 г., в сила от 01.01.2024 г.): „за първите два работни дни от временната неработоспособност“; docs/legal/payroll/KSO-lex-bg-2026-12-18.txt', v),
    ('annual_leave_min_days', 20, NULL, DATE '2026-01-01', NULL, kt,
     'КТ, чл. 155, ал. 4: основният платен годишен отпуск е не по-малко от 20 работни дни; docs/legal/payroll/KT-lex-bg-2026-12-18.txt', v),
    ('unpaid_leave_service_days', 30, NULL, DATE '2026-01-01', NULL, kt,
     'КТ, чл. 160, ал. 3 и КСО, чл. 9, ал. 2, т. 3: неплатеният отпуск до 30 работни дни в една календарна година се признава за трудов и осигурителен стаж; docs/legal/payroll/KT-lex-bg-2026-12-18.txt', v);
END
$$;

ALTER TABLE app.employment_contract
  ADD COLUMN annual_leave_days integer CHECK (annual_leave_days BETWEEN 1 AND 365);

CREATE TABLE app.absence (
  id                 uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id          uuid NOT NULL,
  company_id         uuid NOT NULL,
  contract_id        uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('paid_leave', 'sick', 'unpaid_own', 'unpaid_employer')),
  from_date          date NOT NULL,
  to_date            date NOT NULL,
  continues_previous boolean NOT NULL DEFAULT false,
  document_no        text NOT NULL DEFAULT '' CHECK (length(document_no) <= 40),
  created_at         timestamptz NOT NULL DEFAULT now(),
  CHECK (from_date <= to_date),
  CHECK (kind = 'sick' OR NOT continues_previous),
  FOREIGN KEY (office_id, company_id, contract_id)
    REFERENCES app.employment_contract (office_id, company_id, id) ON DELETE RESTRICT,
  EXCLUDE USING gist (contract_id WITH =, daterange(from_date, to_date, '[]') WITH &&)
);
CREATE INDEX absence_contract ON app.absence (contract_id, from_date);

CREATE TABLE app.leave_entitlement (
  office_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  contract_id uuid NOT NULL,
  year        integer NOT NULL CHECK (year BETWEEN 1990 AND 2100),
  days        integer NOT NULL CHECK (days BETWEEN 0 AND 365),
  basis       text NOT NULL CHECK (length(basis) BETWEEN 1 AND 250),
  PRIMARY KEY (contract_id, year),
  FOREIGN KEY (office_id, company_id, contract_id)
    REFERENCES app.employment_contract (office_id, company_id, id) ON DELETE RESTRICT
);

-- Absences belong to a labour contract and fall inside it.
CREATE FUNCTION app.check_absence() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  c app.employment_contract;
BEGIN
  SELECT * INTO c FROM app.employment_contract WHERE id = NEW.contract_id;
  IF c.kind <> 'labor' THEN
    RAISE EXCEPTION 'Отпуски и болнични има само по трудов договор.' USING ERRCODE = '23514';
  END IF;
  IF NEW.from_date < c.start_date
     OR NEW.to_date > coalesce(c.terminated_on, c.end_date, 'infinity'::date) THEN
    RAISE EXCEPTION 'Отсъствието е извън срока на договора.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_absence BEFORE INSERT OR UPDATE ON app.absence
  FOR EACH ROW EXECUTE FUNCTION app.check_absence();

-- A contract cannot end before absences already entered.
CREATE FUNCTION app.check_contract_absences() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.absence a WHERE a.contract_id = NEW.id
             AND (a.from_date < NEW.start_date
                  OR a.to_date > coalesce(NEW.terminated_on, NEW.end_date, 'infinity'::date))) THEN
    RAISE EXCEPTION 'Има отпуски или болнични извън новия срок на договора.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_contract_absences BEFORE UPDATE ON app.employment_contract
  FOR EACH ROW EXECUTE FUNCTION app.check_contract_absences();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['absence', 'leave_entitlement'] LOOP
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

DROP TABLE app.leave_entitlement;
DROP TABLE app.absence;
DROP TRIGGER check_contract_absences ON app.employment_contract;
DROP FUNCTION app.check_contract_absences();
DROP FUNCTION app.check_absence();
ALTER TABLE app.employment_contract DROP COLUMN annual_leave_days;
DO $$
BEGIN
  PERFORM set_config('app.system_actor', 'migration:payroll-absences', true);
  DELETE FROM app.legal_parameter
   WHERE key IN ('min_insurable_income_self_insured', 'sick_pay_employer_percent',
                 'sick_pay_employer_days', 'annual_leave_min_days', 'unpaid_leave_service_days');
END
$$;
