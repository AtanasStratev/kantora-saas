-- migrate:up

-- ============================================================================
-- VIES checks of counterparties' VAT numbers (docs/phase3-plan.md step 11, ADR-0023).
-- Each check is kept as it was answered: append-only, never changed or deleted, so the
-- office can show when a number was valid and with which consultation number
-- (requestIdentifier). A failed call (service unavailable) is kept too, with its error.
-- ============================================================================
CREATE TABLE app.vat_number_check (
  office_id          uuid NOT NULL,
  company_id         uuid NOT NULL,
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  counterparty_id    uuid NOT NULL,
  vat_number         text NOT NULL CHECK (vat_number ~ '^[A-Z]{2}[0-9A-Z]{2,13}$'),
  status             text NOT NULL CHECK (status IN ('valid', 'invalid', 'error')),
  name               text CHECK (length(name) <= 500),
  address            text CHECK (length(address) <= 1000),
  request_identifier text CHECK (length(request_identifier) <= 100),
  request_date       timestamptz,
  error              text CHECK (length(error) <= 500),
  checked_by         uuid NOT NULL REFERENCES app.users (id),
  checked_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (office_id, company_id, counterparty_id)
    REFERENCES app.counterparty (office_id, company_id, id) ON DELETE RESTRICT,
  CHECK ((status = 'error') = (error IS NOT NULL))
);
CREATE INDEX vat_number_check_counterparty_idx
  ON app.vat_number_check (company_id, counterparty_id, checked_at DESC);

ALTER TABLE app.vat_number_check ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY vat_number_check_select ON app.vat_number_check FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY vat_number_check_insert ON app.vat_number_check FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting())
              AND checked_by = (SELECT app.current_user_id()));
-- Append-only: no UPDATE or DELETE for the application.
GRANT SELECT, INSERT ON app.vat_number_check TO app_user;

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.vat_number_check
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TABLE app.vat_number_check;
