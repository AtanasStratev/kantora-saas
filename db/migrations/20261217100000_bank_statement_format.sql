-- migrate:up

-- ============================================================================
-- CAMT.053 (docs/phase4-plan.md step 7, ADR-0029): the format of the statement file and
-- the bank's opening balance. A CAMT.053 file carries both balances; they come from the
-- file and cannot be changed afterwards (only a typed balance of a CSV/Excel statement
-- may be corrected, ADR-0028).
-- ============================================================================
ALTER TABLE app.bank_statement
  ADD COLUMN format          text NOT NULL DEFAULT 'table' CHECK (format IN ('table', 'camt053')),
  ADD COLUMN opening_date    date,
  ADD COLUMN opening_balance numeric(19, 2),
  ADD CONSTRAINT bank_statement_opening_check CHECK ((opening_date IS NULL) = (opening_balance IS NULL));

CREATE FUNCTION app.guard_bank_statement_closing() RETURNS trigger
  LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
BEGIN
  IF OLD.format <> 'table'
     AND (NEW.closing_date IS DISTINCT FROM OLD.closing_date
          OR NEW.closing_balance IS DISTINCT FROM OLD.closing_balance) THEN
    RAISE EXCEPTION 'Крайното салдо идва от файла на банката и не се променя.'
      USING ERRCODE = 'check_violation';
  END IF;
  RETURN NEW;
END $$;

CREATE TRIGGER guard_closing BEFORE UPDATE ON app.bank_statement
  FOR EACH ROW EXECUTE FUNCTION app.guard_bank_statement_closing();

-- migrate:down

DROP TRIGGER guard_closing ON app.bank_statement;
DROP FUNCTION app.guard_bank_statement_closing();
ALTER TABLE app.bank_statement
  DROP CONSTRAINT bank_statement_opening_check,
  DROP COLUMN opening_balance,
  DROP COLUMN opening_date,
  DROP COLUMN format;
