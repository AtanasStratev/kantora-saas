-- migrate:up

-- Quantities by account (PROMPT.md 6.2, ADR-0066). An account may keep a quantity in ONE
-- unit, so its quantities always add up. A line's quantity goes the way of its side: on the
-- debit it comes in, on the credit it goes out. It is optional: a price difference or a
-- write-down changes the value only. A negative one appears only when a balance is carried
-- whose value and quantity are on opposite sides.
ALTER TABLE app.account
  ADD COLUMN quantity_unit text,
  ADD CONSTRAINT account_quantity_unit_check
    CHECK (quantity_unit = trim(quantity_unit) AND length(quantity_unit) BETWEEN 1 AND 20),
  ADD CONSTRAINT account_quantity_postable_check CHECK (quantity_unit IS NULL OR is_postable);
ALTER TABLE app.journal_line
  ADD COLUMN quantity numeric(19, 4),
  ADD CONSTRAINT journal_line_quantity_check CHECK (quantity <> 0);

-- The unit is the meaning of the quantities already written: it does not change under them.
-- An account of stock items has its quantities, by item, in the stock module.
CREATE FUNCTION app.guard_account_quantity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.quantity_unit IS NOT DISTINCT FROM OLD.quantity_unit THEN
    RETURN NEW;
  END IF;
  IF TG_OP = 'UPDATE' AND OLD.quantity_unit IS NOT NULL AND EXISTS (
       SELECT 1 FROM app.journal_line
        WHERE company_id = NEW.company_id AND account_id = NEW.id AND quantity IS NOT NULL) THEN
    RAISE EXCEPTION 'По сметка % вече има количества в „%“: мярката не се променя.',
      NEW.code, OLD.quantity_unit USING ERRCODE = '23514';
  END IF;
  IF NEW.quantity_unit IS NOT NULL AND EXISTS (
       SELECT 1 FROM app.stock_item WHERE company_id = NEW.company_id AND account_id = NEW.id) THEN
    RAISE EXCEPTION 'Сметка % е на артикули от склада: количествата ѝ се водят там.', NEW.code
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard_quantity BEFORE INSERT OR UPDATE OF quantity_unit ON app.account
  FOR EACH ROW EXECUTE FUNCTION app.guard_account_quantity();

CREATE FUNCTION app.guard_stock_item_quantity() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  a record;
BEGIN
  SELECT code, quantity_unit INTO a FROM app.account WHERE id = NEW.account_id FOR SHARE;
  IF a.quantity_unit IS NOT NULL THEN
    RAISE EXCEPTION 'Сметка % води количества в сметкоплана: артикулите искат друга сметка.', a.code
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard_quantity BEFORE INSERT OR UPDATE OF account_id ON app.stock_item
  FOR EACH ROW EXECUTE FUNCTION app.guard_stock_item_quantity();

CREATE OR REPLACE FUNCTION app.guard_journal_line_analytics()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app'
AS $function$
BEGIN
  IF (SELECT reverses_entry_id FROM app.journal_entry WHERE id = NEW.entry_id) IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.counterparty_id IS NOT NULL
     AND NEW.counterparty_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.counterparty_id END)
     AND NOT (SELECT is_active FROM app.counterparty WHERE id = NEW.counterparty_id) THEN
    RAISE EXCEPTION 'Контрагентът е неактивен.' USING ERRCODE = '23514';
  END IF;
  IF NEW.cost_object_id IS NOT NULL
     AND NEW.cost_object_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.cost_object_id END)
     AND NOT (SELECT is_active FROM app.cost_object WHERE id = NEW.cost_object_id) THEN
    RAISE EXCEPTION 'Обектът е неактивен.' USING ERRCODE = '23514';
  END IF;
  -- The lock keeps the unit from changing while the line is being written.
  IF NEW.quantity IS NOT NULL
     AND (SELECT quantity_unit FROM app.account WHERE id = NEW.account_id FOR SHARE) IS NULL THEN
    RAISE EXCEPTION 'Ред %: сметката не води количества.', NEW.line_no USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

CREATE OR REPLACE FUNCTION app.reverse_entry(p_entry_id uuid, p_date date, p_description text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'app'
AS $function$
DECLARE
  e app.journal_entry%ROWTYPE;
  v_period uuid;
  v_new uuid;
BEGIN
  SELECT * INTO e FROM app.journal_entry WHERE id = p_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Статията не е намерена.' USING ERRCODE = '22023';
  END IF;
  IF e.status <> 'posted' THEN
    RAISE EXCEPTION 'Само осчетоводена статия се сторнира. Черновата може да се изтрие.'
      USING ERRCODE = '22023';
  END IF;
  IF e.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'Това вече е сторно. Сторнирайте оригиналната статия при нужда от нова корекция.'
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM app.journal_entry WHERE reverses_entry_id = p_entry_id) THEN
    RAISE EXCEPTION 'Статията вече е сторнирана.' USING ERRCODE = '22023';
  END IF;
  SELECT p.id INTO v_period FROM app.period p
    JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id
   WHERE p.company_id = e.company_id AND p_date BETWEEN p.start_date AND p.end_date;
  IF v_period IS NULL THEN
    RAISE EXCEPTION 'Няма период за дата %.', to_char(p_date, 'DD.MM.YYYY') USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description,
                                 reverses_entry_id, created_by)
  VALUES (e.office_id, e.company_id, v_period, p_date,
          coalesce(p_description, 'Сторно на статия № ' || e.number), p_entry_id, app.current_user_id())
  RETURNING id INTO v_new;
  INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                description, doc_currency, doc_amount, fx_rate,
                                counterparty_id, document_number, document_date, cost_object_id,
                                is_opening, quantity)
  SELECT office_id, company_id, v_new, line_no, account_id,
         CASE side WHEN 'D' THEN 'C'::app.entry_side ELSE 'D'::app.entry_side END,
         amount, description, doc_currency, doc_amount, fx_rate,
         counterparty_id, document_number, document_date, cost_object_id, is_opening, quantity
    FROM app.journal_line WHERE entry_id = p_entry_id;
  UPDATE app.journal_entry SET status = 'posted' WHERE id = v_new;
  RETURN v_new;
END
$function$;

-- migrate:down

DO $$
BEGIN
  IF EXISTS (SELECT 1 FROM app.journal_line WHERE quantity IS NOT NULL) THEN
    RAISE EXCEPTION 'Има осчетоводени количества: връщането на миграцията би ги изтрило.';
  END IF;
END
$$;
CREATE OR REPLACE FUNCTION app.reverse_entry(p_entry_id uuid, p_date date, p_description text DEFAULT NULL::text)
 RETURNS uuid
 LANGUAGE plpgsql
 SET search_path TO 'pg_catalog', 'app'
AS $function$
DECLARE
  e app.journal_entry%ROWTYPE;
  v_period uuid;
  v_new uuid;
BEGIN
  SELECT * INTO e FROM app.journal_entry WHERE id = p_entry_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Статията не е намерена.' USING ERRCODE = '22023';
  END IF;
  IF e.status <> 'posted' THEN
    RAISE EXCEPTION 'Само осчетоводена статия се сторнира. Черновата може да се изтрие.'
      USING ERRCODE = '22023';
  END IF;
  IF e.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'Това вече е сторно. Сторнирайте оригиналната статия при нужда от нова корекция.'
      USING ERRCODE = '22023';
  END IF;
  IF EXISTS (SELECT 1 FROM app.journal_entry WHERE reverses_entry_id = p_entry_id) THEN
    RAISE EXCEPTION 'Статията вече е сторнирана.' USING ERRCODE = '22023';
  END IF;
  SELECT p.id INTO v_period FROM app.period p
    JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id
   WHERE p.company_id = e.company_id AND p_date BETWEEN p.start_date AND p.end_date;
  IF v_period IS NULL THEN
    RAISE EXCEPTION 'Няма период за дата %.', to_char(p_date, 'DD.MM.YYYY') USING ERRCODE = '22023';
  END IF;

  INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description,
                                 reverses_entry_id, created_by)
  VALUES (e.office_id, e.company_id, v_period, p_date,
          coalesce(p_description, 'Сторно на статия № ' || e.number), p_entry_id, app.current_user_id())
  RETURNING id INTO v_new;
  INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                description, doc_currency, doc_amount, fx_rate,
                                counterparty_id, document_number, document_date, cost_object_id,
                                is_opening)
  SELECT office_id, company_id, v_new, line_no, account_id,
         CASE side WHEN 'D' THEN 'C'::app.entry_side ELSE 'D'::app.entry_side END,
         amount, description, doc_currency, doc_amount, fx_rate,
         counterparty_id, document_number, document_date, cost_object_id, is_opening
    FROM app.journal_line WHERE entry_id = p_entry_id;
  UPDATE app.journal_entry SET status = 'posted' WHERE id = v_new;
  RETURN v_new;
END
$function$;

CREATE OR REPLACE FUNCTION app.guard_journal_line_analytics()
 RETURNS trigger
 LANGUAGE plpgsql
 SECURITY DEFINER
 SET search_path TO 'pg_catalog', 'app'
AS $function$
BEGIN
  IF (SELECT reverses_entry_id FROM app.journal_entry WHERE id = NEW.entry_id) IS NOT NULL THEN
    RETURN NEW;
  END IF;
  IF NEW.counterparty_id IS NOT NULL
     AND NEW.counterparty_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.counterparty_id END)
     AND NOT (SELECT is_active FROM app.counterparty WHERE id = NEW.counterparty_id) THEN
    RAISE EXCEPTION 'Контрагентът е неактивен.' USING ERRCODE = '23514';
  END IF;
  IF NEW.cost_object_id IS NOT NULL
     AND NEW.cost_object_id IS DISTINCT FROM (CASE WHEN TG_OP = 'UPDATE' THEN OLD.cost_object_id END)
     AND NOT (SELECT is_active FROM app.cost_object WHERE id = NEW.cost_object_id) THEN
    RAISE EXCEPTION 'Обектът е неактивен.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$function$;

DROP TRIGGER guard_quantity ON app.stock_item;
DROP FUNCTION app.guard_stock_item_quantity();
DROP TRIGGER guard_quantity ON app.account;
DROP FUNCTION app.guard_account_quantity();
ALTER TABLE app.journal_line
  DROP CONSTRAINT journal_line_quantity_check,
  DROP COLUMN quantity;
ALTER TABLE app.account
  DROP CONSTRAINT account_quantity_postable_check,
  DROP CONSTRAINT account_quantity_unit_check,
  DROP COLUMN quantity_unit;
