-- migrate:up
-- Additions to and deductions from the pay under a labour contract (ADR-0081): for one month or
-- for every month from `from_month` to `to_month` (empty: until it is stopped). The amount and
-- the note are wages and may name a creditor: encrypted together (CLAUDE.md rule 7). An entry is
-- not edited: only its last month changes; nothing changes what a locked month was paid from.

CREATE TABLE app.payroll_item (
  id           uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id    uuid NOT NULL,
  company_id   uuid NOT NULL,
  contract_id  uuid NOT NULL,
  kind         text NOT NULL CHECK (kind IN (
    'bonus', 'permanent', 'overtime', 'night', 'holiday', 'on_call', 'substitution', 'other_pay',
    'social_cash', 'indemnity_notice', 'indemnity_leave', 'indemnity_retirement', 'aid_treatment',
    'advance', 'garnishment', 'overpaid', 'liability', 'loan', 'third_party')),
  from_month   date NOT NULL CHECK (from_month >= DATE '2026-01-01'
                                    AND extract(day FROM from_month) = 1),
  to_month     date CHECK (to_month >= from_month AND extract(day FROM to_month) = 1),
  data_enc     text NOT NULL CHECK (data_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  created_at   timestamptz NOT NULL DEFAULT now(),
  FOREIGN KEY (office_id, company_id, contract_id)
    REFERENCES app.employment_contract (office_id, company_id, id) ON DELETE RESTRICT
);
CREATE INDEX payroll_item_contract ON app.payroll_item (contract_id, from_month);
CREATE INDEX payroll_item_company ON app.payroll_item (company_id, from_month);

CREATE FUNCTION app.check_payroll_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  c app.employment_contract;
  v_end date;
  lo date;
  hi date;
  r app.payroll_item;
BEGIN
  r := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  lo := r.from_month;
  hi := coalesce(r.to_month, 'infinity');
  IF TG_OP = 'UPDATE' THEN
    -- The amount may only be written anew with another key (rekey runs with the triggers off).
    IF (NEW.id, NEW.office_id, NEW.company_id, NEW.contract_id, NEW.kind, NEW.from_month, NEW.data_enc)
       IS DISTINCT FROM (OLD.id, OLD.office_id, OLD.company_id, OLD.contract_id, OLD.kind, OLD.from_month, OLD.data_enc) THEN
      RAISE EXCEPTION 'Променя се само последният месец. За друга сума спрете записа и въведете нов.' USING ERRCODE = '23514';
    END IF;
    -- Only the months between the old and the new end change.
    lo := (least(hi, coalesce(OLD.to_month, 'infinity')) + interval '1 month')::date;
    hi := greatest(hi, coalesce(OLD.to_month, 'infinity'));
  END IF;
  IF EXISTS (SELECT 1 FROM app.period p
             WHERE p.company_id = r.company_id AND p.locked_at IS NOT NULL
               AND p.start_date <= hi AND p.end_date >= lo) THEN
    RAISE EXCEPTION 'Записът засяга заключен период. Ако се повтаря всеки месец, спрете го с последен месец.' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    SELECT * INTO c FROM app.employment_contract WHERE id = NEW.contract_id;
    IF c.kind IS DISTINCT FROM 'labor' THEN
      RAISE EXCEPTION 'Добавки и удръжки се въвеждат само по трудов договор.' USING ERRCODE = '23514';
    END IF;
    v_end := least(coalesce(c.end_date, 'infinity'), coalesce(c.terminated_on, 'infinity'));
    IF NEW.from_month > v_end
       OR coalesce(NEW.to_month, 'infinity') < date_trunc('month', c.start_date)::date THEN
      RAISE EXCEPTION 'Договорът не действа през този месец.' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN r;
END $$;
CREATE TRIGGER check_payroll_item BEFORE INSERT OR UPDATE OR DELETE ON app.payroll_item
  FOR EACH ROW EXECUTE FUNCTION app.check_payroll_item();

ALTER TABLE app.payroll_item ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY payroll_item_select ON app.payroll_item FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_payroll()));
CREATE POLICY payroll_item_insert ON app.payroll_item FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_edit_payroll()));
CREATE POLICY payroll_item_update ON app.payroll_item FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_edit_payroll()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_edit_payroll()));
CREATE POLICY payroll_item_delete ON app.payroll_item FOR DELETE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_edit_payroll()));
GRANT SELECT, INSERT, UPDATE, DELETE ON app.payroll_item TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.payroll_item
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- Where the deductions go in the ledger.
ALTER TABLE app.payroll_posting_setting
  ADD COLUMN advance_receivable_id uuid,
  ADD COLUMN garnishment_payable_id uuid,
  ADD COLUMN staff_receivable_id uuid,
  ADD COLUMN withheld_payable_id uuid,
  ADD FOREIGN KEY (office_id, company_id, advance_receivable_id) REFERENCES app.account (office_id, company_id, id),
  ADD FOREIGN KEY (office_id, company_id, garnishment_payable_id) REFERENCES app.account (office_id, company_id, id),
  ADD FOREIGN KEY (office_id, company_id, staff_receivable_id) REFERENCES app.account (office_id, company_id, id),
  ADD FOREIGN KEY (office_id, company_id, withheld_payable_id) REFERENCES app.account (office_id, company_id, id);

-- migrate:down

ALTER TABLE app.payroll_posting_setting
  DROP COLUMN advance_receivable_id,
  DROP COLUMN garnishment_payable_id,
  DROP COLUMN staff_receivable_id,
  DROP COLUMN withheld_payable_id;
DROP TABLE app.payroll_item;
DROP FUNCTION app.check_payroll_item();
