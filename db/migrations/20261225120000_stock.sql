-- migrate:up

-- ============================================================================
-- Minimal warehouse (phase 8 step 4, ADR-0056): enough for the SAF-T on-demand file
-- (MasterFiles/Products and PhysicalStock, SourceDocuments/MovementOfGoods, XSD V_1.0.3
-- in docs/legal/saf-t), not a full warehouse program.
--   * stock_setting: the company's method of СС 2, т. 9.2 (docs/legal/accounting/
--     SS02-kik-info-2026-12-25.txt): FIFO or weighted average after each receipt.
--     It changes only while the company has no movements.
--   * warehouse (WarehouseID, 35 chars), stock_item (ProductCode 70, Description 256,
--     ProductType = NRA inventory type, UOM = NRA unit code, ProductCommodityCode = CN8 or
--     "0" by the NRA note to MF.P.6) and the inventory account the item is kept on.
--   * stock_movement + stock_movement_line: one document (receipt, issue, transfer, or the
--     opening stock), lines with quantity (SAFquantityType: 6 decimals) and book value.
--     Movement types are the NRA codes; 'opening' is the stock taken over at the start.
--   * Values of issues are computed by packages/domain/stock.ts when the movement is
--     posted and never change afterwards. That is what makes them postable: movements go in
--     date order per item (no line before a later issue of the same item), and a movement is
--     annulled only if no later issue of its items exists.
--   * A movement with a contra account posts its entry (Дт/Кт inventory account) in the
--     same transaction; without one it only records the stock (e.g. a purchase already
--     posted from the purchase journal). Annulment reverses that entry.
--   * Locked periods accept no movement and no annulment, from anyone.
--   * Values are in the books' currency; the warehouse starts in 2026 or later (EUR,
--     CLAUDE.md rule 2), so one item never mixes BGN and EUR values.
-- ============================================================================

CREATE TABLE app.stock_setting (
  office_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  method      text NOT NULL CHECK (method IN ('weighted_average', 'fifo')),
  updated_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (company_id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT
);

CREATE TABLE app.warehouse (
  office_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  code        text NOT NULL CHECK (code ~ '^\S(.*\S)?$' AND length(code) <= 35),
  name        text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  is_active   boolean NOT NULL DEFAULT true,
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  UNIQUE (company_id, code),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT
);

CREATE TABLE app.stock_item (
  office_id       uuid NOT NULL,
  company_id      uuid NOT NULL,
  id              uuid NOT NULL DEFAULT gen_random_uuid(),
  code            text NOT NULL CHECK (code ~ '^\S(.*\S)?$' AND length(code) <= 70),
  name            text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 256),
  inventory_type  text NOT NULL CHECK (inventory_type IN ('10', '20', '30', '40', '50')),
  uom_code        text NOT NULL CHECK (length(uom_code) BETWEEN 1 AND 9),
  commodity_code  text NOT NULL DEFAULT '0' CHECK (commodity_code ~ '^([0-9]{8}|0)$'),
  product_group   text CHECK (length(product_group) <= 70),
  account_id      uuid NOT NULL,
  is_active       boolean NOT NULL DEFAULT true,
  created_at      timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  UNIQUE (company_id, code),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, account_id) REFERENCES app.account (office_id, company_id, id)
);

CREATE TABLE app.stock_movement (
  office_id          uuid NOT NULL,
  company_id         uuid NOT NULL,
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  year               integer NOT NULL,
  number             integer NOT NULL CHECK (number > 0),
  movement_date      date NOT NULL CHECK (movement_date >= DATE '2026-01-01'),
  movement_type      text NOT NULL CHECK (movement_type IN (
                       'opening', '10', '20', '40', '60', '110',
                       '30', '50', '65', '70', '120', '150', '160', '170', '80')),
  warehouse_id       uuid NOT NULL,
  to_warehouse_id    uuid,
  counterparty_id    uuid,
  document_type      text CHECK (length(document_type) <= 35),
  document_number    text CHECK (length(document_number) <= 35),
  document_date      date,
  description        text NOT NULL DEFAULT '' CHECK (length(description) <= 256),
  contra_account_id  uuid,
  entry_id           uuid UNIQUE,
  status             text NOT NULL DEFAULT 'posted' CHECK (status IN ('posted', 'annulled')),
  annul_entry_id     uuid UNIQUE,
  annulled_at        timestamptz,
  created_by         uuid NOT NULL REFERENCES app.users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  UNIQUE (company_id, year, number),
  CHECK (year = extract(year FROM movement_date)),
  CHECK ((movement_type = '80') = (to_warehouse_id IS NOT NULL)),
  CHECK (to_warehouse_id IS DISTINCT FROM warehouse_id),
  CHECK (movement_type NOT IN ('opening', '80') OR contra_account_id IS NULL),
  CHECK ((contra_account_id IS NULL) = (entry_id IS NULL)),
  CHECK ((status = 'annulled') = (annulled_at IS NOT NULL)),
  CHECK (annul_entry_id IS NULL OR status = 'annulled'),
  CHECK (status = 'posted' OR entry_id IS NULL OR annul_entry_id IS NOT NULL),
  FOREIGN KEY (office_id, company_id, warehouse_id) REFERENCES app.warehouse (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, to_warehouse_id) REFERENCES app.warehouse (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, counterparty_id) REFERENCES app.counterparty (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, contra_account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, entry_id) REFERENCES app.journal_entry (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, annul_entry_id) REFERENCES app.journal_entry (office_id, company_id, id)
);
CREATE INDEX stock_movement_date_idx ON app.stock_movement (company_id, movement_date, number);

CREATE TABLE app.stock_movement_line (
  office_id    uuid NOT NULL,
  company_id   uuid NOT NULL,
  movement_id  uuid NOT NULL,
  line_no      integer NOT NULL CHECK (line_no > 0),
  item_id      uuid NOT NULL,
  quantity     numeric(22, 6) NOT NULL CHECK (quantity > 0),
  value        numeric(19, 2) NOT NULL CHECK (value >= 0),
  PRIMARY KEY (movement_id, line_no),
  FOREIGN KEY (office_id, company_id, movement_id) REFERENCES app.stock_movement (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, item_id) REFERENCES app.stock_item (office_id, company_id, id)
);
CREATE INDEX stock_movement_line_item_idx ON app.stock_movement_line (item_id);

-- ---------------------------------------------------------------------------
-- Guards (no role exceptions: imports and jobs obey them too)
-- ---------------------------------------------------------------------------

-- The period of a date of the current company: locked, or missing.
CREATE FUNCTION app.stock_period_problem(p_company uuid, p_date date) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT CASE
    WHEN p.id IS NULL THEN 'За тази дата фирмата няма период.'
    WHEN p.locked_at IS NOT NULL THEN 'Периодът е заключен: складовото движение не се приема.'
  END
  FROM (SELECT 1) one
  LEFT JOIN app.period p ON p.company_id = p_company AND p_date BETWEEN p.start_date AND p.end_date
$$;

-- A later issue (out or transfer, not annulled) of one of the items, after (date, number).
CREATE FUNCTION app.stock_later_issue(p_company uuid, p_items uuid[], p_date date, p_number integer,
                                      p_exclude uuid) RETURNS text
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT format('№ %s от %s', m.number, to_char(m.movement_date, 'DD.MM.YYYY'))
  FROM app.stock_movement m
  JOIN app.stock_movement_line l ON l.movement_id = m.id
  WHERE m.company_id = p_company AND m.status = 'posted' AND m.id <> p_exclude
    AND l.item_id = ANY (p_items)
    AND m.movement_type IN ('30', '50', '65', '70', '120', '150', '160', '170', '80')
    AND (m.movement_date > p_date OR (m.movement_date = p_date AND m.number > p_number))
  ORDER BY m.movement_date, m.number
  LIMIT 1
$$;

CREATE FUNCTION app.guard_stock_setting() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Настройката на склада не се изтрива.' USING ERRCODE = '23514';
  END IF;
  IF NEW.method IS DISTINCT FROM OLD.method
     AND EXISTS (SELECT 1 FROM app.stock_movement WHERE company_id = OLD.company_id) THEN
    RAISE EXCEPTION 'Методът за оценка не се сменя, след като има складови движения (СС 2).'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE UPDATE OR DELETE ON app.stock_setting
  FOR EACH ROW EXECUTE FUNCTION app.guard_stock_setting();

-- An item's account, unit and the code in the nomenclatures; account and unit are fixed
-- once it has movements (its values are on that account, its quantities in that unit).
CREATE FUNCTION app.guard_stock_item() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Артикулът не се изтрива; маркира се като неактивен.' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' AND (NEW.account_id IS DISTINCT FROM OLD.account_id OR NEW.uom_code IS DISTINCT FROM OLD.uom_code)
     AND EXISTS (SELECT 1 FROM app.stock_movement_line WHERE item_id = OLD.id) THEN
    RAISE EXCEPTION 'Сметката и мярката на артикул с движения не се сменят.' USING ERRCODE = '23514';
  END IF;
  IF NOT (SELECT is_postable FROM app.account WHERE id = NEW.account_id) THEN
    RAISE EXCEPTION 'Сметката на артикула трябва да е аналитична (без подсметки).' USING ERRCODE = '23514';
  END IF;
  IF (TG_OP = 'INSERT' OR NEW.uom_code IS DISTINCT FROM OLD.uom_code)
     AND NOT EXISTS (SELECT 1 FROM app.saft_nomenclature WHERE kind = 'uom' AND code = NEW.uom_code) THEN
    RAISE EXCEPTION 'Мярката % я няма в номенклатурата на мерните единици на НАП.', NEW.uom_code
      USING ERRCODE = '23514';
  END IF;
  IF NEW.commodity_code <> '0' AND (TG_OP = 'INSERT' OR NEW.commodity_code IS DISTINCT FROM OLD.commodity_code)
     AND NOT EXISTS (SELECT 1 FROM app.saft_nomenclature WHERE kind = 'cn8' AND code = NEW.commodity_code) THEN
    RAISE EXCEPTION 'Кодът % го няма в Комбинираната номенклатура (NC8_TARIC).', NEW.commodity_code
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON app.stock_item
  FOR EACH ROW EXECUTE FUNCTION app.guard_stock_item();

CREATE FUNCTION app.guard_warehouse() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  RAISE EXCEPTION 'Складът не се изтрива; маркира се като неактивен.' USING ERRCODE = '23514';
END
$$;
CREATE TRIGGER guard BEFORE DELETE ON app.warehouse
  FOR EACH ROW EXECUTE FUNCTION app.guard_warehouse();

-- Movements: open period; never deleted; the only change is posted → annulled, allowed
-- when no later issue of its items exists (their values were computed after this one).
CREATE FUNCTION app.guard_stock_movement() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_problem text;
  v_later text;
BEGIN
  IF TG_OP = 'DELETE' THEN
    RAISE EXCEPTION 'Складовото движение не се изтрива; анулира се (ЗСч, чл. 8).' USING ERRCODE = '23514';
  END IF;
  v_problem := app.stock_period_problem(NEW.company_id, NEW.movement_date);
  IF v_problem IS NOT NULL THEN
    RAISE EXCEPTION '%', v_problem USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'INSERT' THEN
    IF NEW.status <> 'posted' THEN
      RAISE EXCEPTION 'Новото движение е осчетоводено.' USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  IF OLD.status = 'posted' AND NEW.status = 'annulled'
     AND (to_jsonb(NEW) - 'status' - 'annul_entry_id' - 'annulled_at')
       = (to_jsonb(OLD) - 'status' - 'annul_entry_id' - 'annulled_at') THEN
    v_later := app.stock_later_issue(OLD.company_id,
                 ARRAY(SELECT item_id FROM app.stock_movement_line WHERE movement_id = OLD.id),
                 OLD.movement_date, OLD.number, OLD.id);
    IF v_later IS NOT NULL THEN
      RAISE EXCEPTION 'След това движение има изписване на същите артикули (%); анулирайте първо него.', v_later
        USING ERRCODE = '23514';
    END IF;
    RETURN NEW;
  END IF;
  RAISE EXCEPTION 'Осчетоводеното складово движение не се променя; анулира се и се съставя ново (ЗСч, чл. 8).'
    USING ERRCODE = '23514';
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON app.stock_movement
  FOR EACH ROW EXECUTE FUNCTION app.guard_stock_movement();

-- Lines: written only in the transaction that created their movement, never changed;
-- no line before a later issue of the same item (that issue's value would be wrong).
CREATE FUNCTION app.guard_stock_movement_line() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  m app.stock_movement%ROWTYPE;
  v_later text;
BEGIN
  IF TG_OP <> 'INSERT' THEN
    RAISE EXCEPTION 'Редовете на складовото движение не се променят.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO m FROM app.stock_movement WHERE id = NEW.movement_id;
  IF m.created_at <> now() OR m.status <> 'posted' THEN
    RAISE EXCEPTION 'Към осчетоводено движение не се добавят редове.' USING ERRCODE = '23514';
  END IF;
  v_later := app.stock_later_issue(m.company_id, ARRAY[NEW.item_id], m.movement_date,
               CASE WHEN m.movement_type = 'opening' THEN 0 ELSE m.number END, m.id);
  IF v_later IS NOT NULL THEN
    RAISE EXCEPTION 'Ред %: артикулът има по-късно изписване (%); движенията се въвеждат по ред на датите.',
      NEW.line_no, v_later USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE OR DELETE ON app.stock_movement_line
  FOR EACH ROW EXECUTE FUNCTION app.guard_stock_movement_line();

-- ---------------------------------------------------------------------------
-- Isolation
-- ---------------------------------------------------------------------------
ALTER TABLE app.stock_setting       ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.warehouse           ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.stock_item          ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.stock_movement      ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.stock_movement_line ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;

DO $$
DECLARE
  t text;
  w text;
  scope text := 'office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
                 AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))';
BEGIN
  FOREACH t IN ARRAY ARRAY['stock_setting', 'warehouse', 'stock_item', 'stock_movement', 'stock_movement_line'] LOOP
    w := CASE t WHEN 'stock_setting' THEN 'app.can_manage_chart()' ELSE 'app.can_post_accounting()' END;
    EXECUTE format('CREATE POLICY %I ON app.%I FOR SELECT TO app_user USING (%s AND (SELECT app.can_view_accounting()))',
                   t || '_select', t, scope);
    EXECUTE format('CREATE POLICY %I ON app.%I FOR INSERT TO app_user WITH CHECK (%s AND (SELECT %s))',
                   t || '_insert', t, scope, w);
    IF t <> 'stock_movement_line' THEN
      EXECUTE format('CREATE POLICY %I ON app.%I FOR UPDATE TO app_user USING (%s AND (SELECT %s)) WITH CHECK (%s)',
                     t || '_update', t, scope, w, scope);
      EXECUTE format('GRANT SELECT, INSERT, UPDATE ON app.%I TO app_user', t);
    ELSE
      EXECUTE format('GRANT SELECT, INSERT ON app.%I TO app_user', t);
    END IF;
    EXECUTE format('CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.%I
                    FOR EACH ROW EXECUTE FUNCTION app.audit_row()', t);
  END LOOP;
END
$$;
-- Who posts a movement is who created it.
ALTER POLICY stock_movement_insert ON app.stock_movement
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting())
              AND created_by = (SELECT app.current_user_id()));

-- migrate:down

DROP TABLE app.stock_movement_line;
DROP TABLE app.stock_movement;
DROP TABLE app.stock_item;
DROP TABLE app.warehouse;
DROP TABLE app.stock_setting;
DROP FUNCTION app.guard_stock_movement_line();
DROP FUNCTION app.guard_stock_movement();
DROP FUNCTION app.guard_warehouse();
DROP FUNCTION app.guard_stock_item();
DROP FUNCTION app.guard_stock_setting();
DROP FUNCTION app.stock_later_issue(uuid, uuid[], date, integer, uuid);
DROP FUNCTION app.stock_period_problem(uuid, date);
