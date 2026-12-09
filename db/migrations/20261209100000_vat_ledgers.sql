-- migrate:up

-- ============================================================================
-- VAT ledgers (docs/phase3-plan.md step 6, ADR-0019; ППЗДДС приложение № 12, ЗДДС чл. 72,
-- ЗВЕРБ чл. 50, texts in docs/legal/vat and docs/legal/euro).
--   * Every line has a tax TREATMENT: it decides the ledger column (a rate alone does
--     not: a 0 % sale may be in column 02-14, 02-15 or 02-16).
--   * Treatments without tax (exempt, services by чл. 21, ал. 2, ...) carry no rate.
--   * A document has a LEDGER PERIOD: for a sale the month of the tax event; for a
--     purchase that month or one of the next 12 (ЗДДС чл. 72, ал. 1).
-- ============================================================================

-- Backfill of the NEW columns of documents already posted: a schema change, not a change of
-- a document. The immutability guards are paused only for these two statements, inside
-- this migration's transaction, and switched back on right after.
SELECT set_config('app.system_actor', 'migration:vat-ledgers', true);
ALTER TABLE app.vat_document DISABLE TRIGGER guard;
ALTER TABLE app.vat_document_line DISABLE TRIGGER guard;

ALTER TABLE app.vat_document
  ADD COLUMN ledger_month date,
  ADD COLUMN goods_description text NOT NULL DEFAULT '' CHECK (length(goods_description) <= 200);
UPDATE app.vat_document SET ledger_month = date_trunc('month', tax_event_date)::date;
ALTER TABLE app.vat_document
  ALTER COLUMN ledger_month SET NOT NULL,
  ADD CONSTRAINT vat_document_ledger_month_check CHECK (
    ledger_month = date_trunc('month', ledger_month)::date
    AND ledger_month >= date_trunc('month', tax_event_date)::date
    AND (direction = 'purchase' OR ledger_month = date_trunc('month', tax_event_date)::date)
    AND ledger_month <= (date_trunc('month', tax_event_date) + interval '12 months')::date
  );
CREATE INDEX vat_document_ledger_idx ON app.vat_document (company_id, direction, ledger_month);

ALTER TABLE app.vat_document_line
  ADD COLUMN treatment text,
  ALTER COLUMN rate_key DROP NOT NULL,
  ALTER COLUMN rate_percent DROP NOT NULL;
UPDATE app.vat_document_line l SET treatment = CASE
    WHEN d.direction = 'purchase' THEN 'full_credit'
    WHEN l.rate_key = 'vat_rate_reduced_9' THEN 'domestic_9'
    WHEN l.rate_key = 'vat_rate_zero' THEN 'zero_ch3'
    ELSE 'domestic_20' END
  FROM app.vat_document d WHERE d.id = l.document_id;
ALTER TABLE app.vat_document_line
  ALTER COLUMN treatment SET NOT NULL,
  ADD CONSTRAINT vat_document_line_treatment_check CHECK (treatment IN (
    -- sales (ledger columns 02-11/21, 02-13/24, 02-14, 02-15, 02-16, 02-17, 02-18, 02-19, 02-25)
    'domestic_20', 'domestic_9', 'zero_ch3', 'zero_icd', 'zero_140_146_173',
    'services_21_2', 'supply_69_2', 'exempt', 'triangular_sale',
    -- purchases (03-30, 03-31/41, 03-32/42, 03-44)
    'no_credit', 'full_credit', 'partial_credit', 'triangular_purchase')),
  -- The rate the treatment requires (key names only: the values are legal_parameter's).
  ADD CONSTRAINT vat_document_line_treatment_rate_check CHECK (
    CASE treatment
      WHEN 'domestic_20' THEN rate_key = 'vat_rate_standard'
      WHEN 'domestic_9' THEN rate_key = 'vat_rate_reduced_9'
      WHEN 'zero_ch3' THEN rate_key = 'vat_rate_zero'
      WHEN 'zero_icd' THEN rate_key = 'vat_rate_zero'
      WHEN 'zero_140_146_173' THEN rate_key = 'vat_rate_zero'
      WHEN 'no_credit' THEN rate_key IS NOT NULL
      WHEN 'full_credit' THEN rate_key IS NOT NULL
      WHEN 'partial_credit' THEN rate_key IS NOT NULL
      ELSE rate_key IS NULL AND rate_percent IS NULL AND vat_amount = 0
    END),
  ADD CONSTRAINT vat_document_line_rate_pair_check CHECK ((rate_key IS NULL) = (rate_percent IS NULL));

ALTER TABLE app.vat_document ENABLE TRIGGER guard;
ALTER TABLE app.vat_document_line ENABLE TRIGGER guard;

-- A line's treatment must belong to its document's direction.
CREATE FUNCTION app.guard_vat_line_treatment() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_direction text;
BEGIN
  SELECT direction INTO v_direction FROM app.vat_document WHERE id = NEW.document_id;
  IF (v_direction = 'purchase') <> (NEW.treatment IN ('no_credit', 'full_credit', 'partial_credit', 'triangular_purchase')) THEN
    RAISE EXCEPTION 'Ред %: видът на облагане не е за %.', NEW.line_no,
      CASE v_direction WHEN 'purchase' THEN 'покупка' ELSE 'продажба' END USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard_treatment BEFORE INSERT OR UPDATE ON app.vat_document_line
  FOR EACH ROW EXECUTE FUNCTION app.guard_vat_line_treatment();

-- On posting, a line with a rate must carry the legal rate on the tax event date (the
-- check of migration 20261128100000, now skipping lines without a rate).
CREATE OR REPLACE FUNCTION app.guard_vat_document() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  bad record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'Осчетоводен документ не се изтрива.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'posted' THEN
    RAISE EXCEPTION 'Осчетоводен документ не се променя. Коригира се с известие или сторно.'
      USING ERRCODE = '23514';
  END IF;
  -- The default ledger month: the month of the tax event (ЗДДС чл. 72, ал. 1).
  NEW.ledger_month := coalesce(NEW.ledger_month, date_trunc('month', NEW.tax_event_date)::date);
  IF NEW.status = 'posted' THEN
    SELECT l.line_no, l.rate_key, l.rate_percent, app.legal_numeric(l.rate_key, NEW.tax_event_date) AS legal
      INTO bad
      FROM app.vat_document_line l
     WHERE l.document_id = NEW.id AND l.rate_key IS NOT NULL
       AND app.legal_numeric(l.rate_key, NEW.tax_event_date) IS DISTINCT FROM l.rate_percent
     ORDER BY l.line_no LIMIT 1;
    IF FOUND THEN
      IF bad.legal IS NULL THEN
        RAISE EXCEPTION 'Ред %: няма проверена ставка „%“ към %. Ставките се въвеждат от официален източник.',
          bad.line_no, bad.rate_key, to_char(NEW.tax_event_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
      END IF;
      RAISE EXCEPTION 'Ред %: ставката към % е %, а не %.', bad.line_no,
        to_char(NEW.tax_event_date, 'DD.MM.YYYY'), bad.legal, bad.rate_percent USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.vat_document_line WHERE document_id = NEW.id) THEN
      RAISE EXCEPTION 'Документът няма редове.' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;

-- migrate:down

CREATE OR REPLACE FUNCTION app.guard_vat_document() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  bad record;
BEGIN
  IF TG_OP = 'DELETE' THEN
    IF OLD.status = 'posted' THEN
      RAISE EXCEPTION 'Осчетоводен документ не се изтрива.' USING ERRCODE = '23514';
    END IF;
    RETURN OLD;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.status = 'posted' THEN
    RAISE EXCEPTION 'Осчетоводен документ не се променя. Коригира се с известие или сторно.'
      USING ERRCODE = '23514';
  END IF;
  IF NEW.status = 'posted' THEN
    SELECT l.line_no, l.rate_key, l.rate_percent, app.legal_numeric(l.rate_key, NEW.tax_event_date) AS legal
      INTO bad
      FROM app.vat_document_line l
     WHERE l.document_id = NEW.id
       AND app.legal_numeric(l.rate_key, NEW.tax_event_date) IS DISTINCT FROM l.rate_percent
     ORDER BY l.line_no LIMIT 1;
    IF FOUND THEN
      IF bad.legal IS NULL THEN
        RAISE EXCEPTION 'Ред %: няма проверена ставка „%“ към %. Ставките се въвеждат от официален източник.',
          bad.line_no, bad.rate_key, to_char(NEW.tax_event_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
      END IF;
      RAISE EXCEPTION 'Ред %: ставката към % е %, а не %.', bad.line_no,
        to_char(NEW.tax_event_date, 'DD.MM.YYYY'), bad.legal, bad.rate_percent USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.vat_document_line WHERE document_id = NEW.id) THEN
      RAISE EXCEPTION 'Документът няма редове.' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN NEW;
END
$$;
DROP TRIGGER guard_treatment ON app.vat_document_line;
DROP FUNCTION app.guard_vat_line_treatment();
-- Lines without a rate cannot go back to the old shape: the down migration refuses then.
ALTER TABLE app.vat_document_line
  DROP CONSTRAINT vat_document_line_rate_pair_check,
  DROP CONSTRAINT vat_document_line_treatment_rate_check,
  DROP CONSTRAINT vat_document_line_treatment_check,
  DROP COLUMN treatment,
  ALTER COLUMN rate_key SET NOT NULL,
  ALTER COLUMN rate_percent SET NOT NULL;
DROP INDEX app.vat_document_ledger_idx;
ALTER TABLE app.vat_document
  DROP CONSTRAINT vat_document_ledger_month_check,
  DROP COLUMN goods_description,
  DROP COLUMN ledger_month;
