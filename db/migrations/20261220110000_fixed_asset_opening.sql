-- migrate:up

-- ============================================================================
-- ДМА: активи, поети от друга програма (docs/phase5-plan.md step 8, ADR-0036).
--   * opening_date: the end of the month up to which the old program depreciated the
--     asset; opening_accumulated and opening_tax_accumulated: what it had charged by then,
--     in the books' currency of that date (opening_currency). The plans go on from the
--     next month (packages/domain/src/depreciation.ts).
--   * Nothing is posted: the balances of the 20x and 241 accounts come with the opening
--     balances of the books; step 9 reconciles the register with them.
--   * Changes of the asset come after the opening date.
-- ============================================================================

ALTER TABLE app.fixed_asset
  ADD COLUMN opening_date             date,
  ADD COLUMN opening_currency         app.ledger_currency,
  ADD COLUMN opening_accumulated      numeric(19, 2) CHECK (opening_accumulated >= 0),
  ADD COLUMN opening_tax_accumulated  numeric(19, 2) CHECK (opening_tax_accumulated >= 0),
  ADD CONSTRAINT fixed_asset_opening CHECK (
    (opening_date IS NULL AND opening_currency IS NULL AND opening_accumulated IS NULL
     AND opening_tax_accumulated IS NULL)
    OR (opening_date IS NOT NULL AND opening_currency IS NOT NULL
        AND opening_accumulated IS NOT NULL
        AND opening_date = (date_trunc('month', opening_date) + interval '1 month - 1 day')::date
        AND opening_currency = CASE WHEN opening_date < DATE '2026-01-01'
                                    THEN 'BGN' ELSE 'EUR' END::app.ledger_currency
        AND put_in_use_date IS NOT NULL AND put_in_use_date <= opening_date)
  );

CREATE FUNCTION app.guard_fixed_asset_change_opening() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_opening date;
BEGIN
  SELECT opening_date INTO v_opening FROM app.fixed_asset WHERE id = NEW.asset_id;
  IF NEW.kind <> 'tax_rate' AND v_opening IS NOT NULL AND NEW.change_date <= v_opening THEN
    RAISE EXCEPTION 'Активът е поет с натрупаната амортизация към %: промените са след тази дата.',
      to_char(v_opening, 'DD.MM.YYYY') USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER opening BEFORE INSERT ON app.fixed_asset_change
  FOR EACH ROW EXECUTE FUNCTION app.guard_fixed_asset_change_opening();

-- migrate:down

DROP TRIGGER opening ON app.fixed_asset_change;
DROP FUNCTION app.guard_fixed_asset_change_opening();
ALTER TABLE app.fixed_asset
  DROP CONSTRAINT fixed_asset_opening,
  DROP COLUMN opening_tax_accumulated,
  DROP COLUMN opening_accumulated,
  DROP COLUMN opening_currency,
  DROP COLUMN opening_date;
