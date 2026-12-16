-- migrate:up

-- ============================================================================
-- Равняване (docs/phase4-plan.md step 10, ADR-0028): the bank's closing balance of a
-- statement and its date. A CSV/Excel statement rarely carries it, so the accountant
-- types it from the statement; MT940 and CAMT.053 readers (steps 7–8) will fill it. It
-- changes nothing in the books, so it may be corrected (the audit log keeps every value).
-- ============================================================================
ALTER TABLE app.bank_statement
  ADD COLUMN closing_date    date,
  ADD COLUMN closing_balance numeric(19, 2),
  ADD CONSTRAINT bank_statement_closing_check CHECK ((closing_date IS NULL) = (closing_balance IS NULL));

-- Only these two columns may change; the file itself never does.
GRANT UPDATE (closing_date, closing_balance) ON app.bank_statement TO app_user;
-- Anyone who may post can type it, not only the one who imported the file.
CREATE POLICY bank_statement_closing ON app.bank_statement FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));

-- migrate:down

DROP POLICY bank_statement_closing ON app.bank_statement;
REVOKE UPDATE (closing_date, closing_balance) ON app.bank_statement FROM app_user;
ALTER TABLE app.bank_statement
  DROP CONSTRAINT bank_statement_closing_check,
  DROP COLUMN closing_balance,
  DROP COLUMN closing_date;
