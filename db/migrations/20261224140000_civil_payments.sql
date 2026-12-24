-- migrate:up
-- Payments under civil contracts (ADR-0048). The amount and the other insurable income are
-- wages: encrypted at field level like the contract amount (ADR-0044). The flags are what the
-- person declared to the payer for the month of payment.

CREATE TABLE app.civil_payment (
  id                     uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  office_id              uuid NOT NULL,
  company_id             uuid NOT NULL,
  contract_id            uuid NOT NULL,
  paid_on                date NOT NULL CHECK (paid_on >= DATE '2026-01-01'),
  amount_enc             text NOT NULL CHECK (amount_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  insured_elsewhere      boolean NOT NULL DEFAULT false,
  other_insurable_enc    text CHECK (other_insurable_enc ~ '^v[0-9]{1,4}\.[A-Za-z0-9_-]+$'),
  self_insured_declared  boolean NOT NULL DEFAULT false,
  withhold_q4            boolean NOT NULL DEFAULT false,
  document_no            text NOT NULL DEFAULT '' CHECK (length(document_no) <= 40),
  created_at             timestamptz NOT NULL DEFAULT now(),
  CHECK (insured_elsewhere OR other_insurable_enc IS NULL),
  FOREIGN KEY (office_id, company_id, contract_id)
    REFERENCES app.employment_contract (office_id, company_id, id) ON DELETE RESTRICT
);
CREATE INDEX civil_payment_contract ON app.civil_payment (contract_id, paid_on);

-- Payments belong to a civil contract and are not made before it is signed.
CREATE FUNCTION app.check_civil_payment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  c app.employment_contract;
BEGIN
  SELECT * INTO c FROM app.employment_contract WHERE id = NEW.contract_id;
  IF c.kind <> 'civil' THEN
    RAISE EXCEPTION 'Плащания се въвеждат само по граждански договор.' USING ERRCODE = '23514';
  END IF;
  IF NEW.paid_on < c.signed_on THEN
    RAISE EXCEPTION 'Плащането е преди сключването на договора.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END $$;
CREATE TRIGGER check_civil_payment BEFORE INSERT OR UPDATE ON app.civil_payment
  FOR EACH ROW EXECUTE FUNCTION app.check_civil_payment();

DO $$
DECLARE t text;
BEGIN
  FOREACH t IN ARRAY ARRAY['civil_payment'] LOOP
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

DROP TABLE app.civil_payment;
DROP FUNCTION app.check_civil_payment();
