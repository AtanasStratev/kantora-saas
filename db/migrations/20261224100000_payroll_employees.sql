-- migrate:up

-- ============================================================================
-- Payroll, step 2 (docs/phase7-plan.md, ADR-0044): employees and their contracts.
--   * Who: only the owner and the payroll role read or change anything here (PRD §2:
--     "ЕГН и заплати виждат само ТРЗ и собственикът"). The other roles see no rows.
--   * Personal data (CLAUDE.md rule 7): the ЕГН/ЛНЧ, the address, the IBAN and every
--     wage are encrypted in the application (AES-256-GCM, ADR-0024). The database and the
--     audit log hold only ciphertext; `egn_index` is a blind index for "already entered".
--   * A labour contract's terms (position, wage, hours) are versions by date: an
--     additional agreement is a new `contract_term` from its date, history is kept.
--   * Nothing is deleted: a contract ends with `terminated_on`, an employee is deactivated.
-- ============================================================================

CREATE FUNCTION app.can_view_payroll() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT app.current_office_role() IN ('owner', 'payroll')
$$;
CREATE FUNCTION app.can_edit_payroll() RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT app.current_office_role() IN ('owner', 'payroll')
$$;
GRANT EXECUTE ON FUNCTION app.can_view_payroll(), app.can_edit_payroll() TO app_user;

CREATE TABLE app.employee (
  office_id     uuid NOT NULL,
  company_id    uuid NOT NULL,
  id            uuid NOT NULL DEFAULT gen_random_uuid(),
  full_name     text NOT NULL CHECK (length(trim(full_name)) BETWEEN 1 AND 150),
  id_kind       text NOT NULL CHECK (id_kind IN ('egn', 'lnch')),
  egn_enc       text NOT NULL CHECK (egn_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  egn_index     text NOT NULL CHECK (egn_index ~ '^[0-9a-f]{64}$'),
  birth_date    date NOT NULL CHECK (birth_date >= DATE '1900-01-01'),
  address_enc   text CHECK (address_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  iban_enc      text CHECK (iban_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  iban_last4    text CHECK (iban_last4 ~ '^[A-Z0-9]{4}$'),
  is_active     boolean NOT NULL DEFAULT true,
  created_at    timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  UNIQUE (company_id, egn_index),
  CHECK ((iban_enc IS NULL) = (iban_last4 IS NULL)),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT
);

CREATE TABLE app.employment_contract (
  office_id          uuid NOT NULL,
  company_id         uuid NOT NULL,
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  employee_id        uuid NOT NULL,
  kind               text NOT NULL CHECK (kind IN ('labor', 'civil')),
  number             text NOT NULL DEFAULT '' CHECK (length(number) <= 30),
  signed_on          date NOT NULL,
  start_date         date NOT NULL,
  end_date           date,
  terminated_on      date,
  termination_basis  text NOT NULL DEFAULT '' CHECK (length(termination_basis) <= 200),
  -- Civil contracts only: what is agreed and the agreed sum (encrypted).
  subject            text NOT NULL DEFAULT '' CHECK (length(subject) <= 500),
  amount_enc         text CHECK (amount_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  CHECK (start_date >= DATE '2000-01-01' AND signed_on >= DATE '2000-01-01'),
  CHECK (end_date IS NULL OR end_date >= start_date),
  CHECK (terminated_on IS NULL OR terminated_on >= start_date),
  CHECK ((terminated_on IS NULL) = (termination_basis = '')),
  CHECK (CASE kind WHEN 'civil' THEN amount_enc IS NOT NULL AND length(trim(subject)) > 0
                   ELSE amount_enc IS NULL AND subject = '' END),
  FOREIGN KEY (office_id, company_id, employee_id)
    REFERENCES app.employee (office_id, company_id, id)
);
CREATE INDEX employment_contract_employee ON app.employment_contract (employee_id);

-- The terms of a labour contract from a date: the contract itself (from its start) and
-- each additional agreement. Hours per day: up to 8 (КТ, чл. 136, ал. 3).
CREATE TABLE app.contract_term (
  office_id      uuid NOT NULL,
  company_id     uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  contract_id    uuid NOT NULL,
  valid_from     date NOT NULL,
  position_name  text NOT NULL CHECK (length(trim(position_name)) BETWEEN 1 AND 150),
  position_code  text NOT NULL CHECK (position_code ~ '^[0-9]{4,8}$'),
  salary_enc     text NOT NULL CHECK (salary_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  hours_per_day  smallint NOT NULL CHECK (hours_per_day BETWEEN 1 AND 8),
  agreement_no   text NOT NULL DEFAULT '' CHECK (length(agreement_no) <= 30),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (contract_id, valid_from),
  FOREIGN KEY (office_id, company_id, contract_id)
    REFERENCES app.employment_contract (office_id, company_id, id)
);

-- Terms belong to a labour contract and fall inside it.
CREATE FUNCTION app.check_contract_term() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  c app.employment_contract;
BEGIN
  SELECT * INTO c FROM app.employment_contract WHERE id = NEW.contract_id;
  IF c.kind <> 'labor' THEN
    RAISE EXCEPTION 'Условия по дата има само трудовият договор.' USING ERRCODE = '23514';
  END IF;
  IF NEW.valid_from < c.start_date
     OR NEW.valid_from > coalesce(c.terminated_on, c.end_date, 'infinity'::date) THEN
    RAISE EXCEPTION 'Датата на условията е извън срока на договора.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_contract_term BEFORE INSERT OR UPDATE ON app.contract_term
  FOR EACH ROW EXECUTE FUNCTION app.check_contract_term();

-- A contract cannot end before terms that are already in force.
CREATE FUNCTION app.check_contract_dates() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.employee_id <> OLD.employee_id OR NEW.kind <> OLD.kind THEN
    RAISE EXCEPTION 'Служителят и видът на договора не се сменят.' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM app.contract_term t WHERE t.contract_id = NEW.id
             AND (t.valid_from < NEW.start_date
                  OR t.valid_from > coalesce(NEW.terminated_on, NEW.end_date, 'infinity'::date))) THEN
    RAISE EXCEPTION 'Има условия по договора извън новия му срок.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_contract_dates BEFORE UPDATE ON app.employment_contract
  FOR EACH ROW EXECUTE FUNCTION app.check_contract_dates();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['employee', 'employment_contract', 'contract_term'] LOOP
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
    -- No DELETE: contracts end, employees are deactivated.
    EXECUTE format('GRANT SELECT, INSERT, UPDATE ON app.%I TO app_user', t);
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.%I
      FOR EACH ROW EXECUTE FUNCTION app.audit_row()', t);
  END LOOP;
END $$;

-- migrate:down

DROP TABLE app.contract_term;
DROP FUNCTION app.check_contract_term();
DROP TABLE app.employment_contract;
DROP FUNCTION app.check_contract_dates();
DROP TABLE app.employee;
DROP FUNCTION app.can_edit_payroll();
DROP FUNCTION app.can_view_payroll();
