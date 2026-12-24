-- migrate:up

-- ============================================================================
-- Account → SAF-T (phase 8 step 3, ADR-0055). MasterFiles/GeneralLedgerAccounts needs, for
-- every account of the chart, AccountID from the NRA nomenclature (XSD SAFAccountType:
-- [1-9][0-9]{2,4}) and AccountType (XSD enumeration Active / Passive / Bifunctional).
-- Both are set by the accountant; the program only suggests them. Changes are audited by
-- the account table's existing audit trigger. Postings are not affected.
-- ============================================================================

ALTER TABLE app.account
  ADD COLUMN saft_account_type text
    CHECK (saft_account_type IN ('Active', 'Passive', 'Bifunctional')),
  ADD CONSTRAINT account_saft_code_format CHECK (saft_account_code ~ '^[1-9][0-9]{2,4}$');

-- The code must exist in a loaded version of the nomenclature (which version applies to a
-- period is checked when the file is generated).
CREATE FUNCTION app.guard_account_saft_code() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.saft_account_code IS NOT NULL
     AND NEW.saft_account_code IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.saft_account_code END)
     AND NOT EXISTS (SELECT 1 FROM app.saft_nomenclature
                     WHERE kind = 'account' AND code = NEW.saft_account_code) THEN
    RAISE EXCEPTION 'Кодът % го няма в номенклатурата на сметките на НАП.', NEW.saft_account_code
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard_saft_code BEFORE INSERT OR UPDATE OF saft_account_code ON app.account
  FOR EACH ROW EXECUTE FUNCTION app.guard_account_saft_code();

-- migrate:down

DROP TRIGGER guard_saft_code ON app.account;
DROP FUNCTION app.guard_account_saft_code();
ALTER TABLE app.account
  DROP CONSTRAINT account_saft_code_format,
  DROP COLUMN saft_account_type;
