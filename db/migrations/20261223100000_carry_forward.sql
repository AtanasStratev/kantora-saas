-- migrate:up
-- ============================================================================
-- Пренос на салдата в новата година (docs/phase6-plan.md step 8, ADR-0042).
--   * carry_forward_run: one posted entry dated the first day of the new year with an
--     opening line (is_opening) for every position of the old year that has a balance:
--     account, counterparty, document, cost object, currency. Both years are in the same
--     ledger currency; BGN 2025 → EUR 2026 is the conversion (ADR-0016), not a carry-forward.
--   * `source` is the old year's positions when the entry was made: if the old year is
--     corrected later, the carry-forward is stale and is done again (reversal + new entry).
--   * Undone by reversing the entry; at most one live carry-forward into a year, and the
--     year has only one set of opening lines in force (check_entry_opening).
--   * Like the conversion, the lines keep the analytics of their positions, so today's
--     analytic requirements of the chart are not checked against them.
-- ============================================================================
CREATE TABLE app.carry_forward_run (
  office_id    uuid NOT NULL,
  company_id   uuid NOT NULL,
  id           uuid NOT NULL DEFAULT gen_random_uuid(),
  from_year_id uuid NOT NULL REFERENCES app.fiscal_year (id),
  to_year_id   uuid NOT NULL REFERENCES app.fiscal_year (id),
  entry_id     uuid NOT NULL UNIQUE,
  source       jsonb NOT NULL,
  created_by   uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at   timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, entry_id) REFERENCES app.journal_entry (office_id, company_id, id)
);
CREATE INDEX carry_forward_run_to_idx ON app.carry_forward_run (company_id, to_year_id);

CREATE FUNCTION app.guard_carry_forward_run() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  e app.journal_entry%ROWTYPE;
  f app.fiscal_year%ROWTYPE;
  t app.fiscal_year%ROWTYPE;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('carry_forward'), hashtext(NEW.company_id::text));
  SELECT * INTO e FROM app.journal_entry WHERE id = NEW.entry_id;
  SELECT * INTO f FROM app.fiscal_year WHERE id = NEW.from_year_id;
  SELECT * INTO t FROM app.fiscal_year WHERE id = NEW.to_year_id;
  IF f.company_id IS DISTINCT FROM NEW.company_id OR t.company_id IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'Годината не е на тази фирма.' USING ERRCODE = '23514';
  END IF;
  IF t.year <> f.year + 1 THEN
    RAISE EXCEPTION 'Салдата се пренасят в следващата година.' USING ERRCODE = '23514';
  END IF;
  IF t.ledger_currency <> f.ledger_currency THEN
    RAISE EXCEPTION 'Годините са в различна валута: салдата се превалутират, не се пренасят.'
      USING ERRCODE = '23514';
  END IF;
  IF e.entry_date <> t.start_date OR e.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'Преносът е статия към първия ден на новата година.' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM app.carry_forward_run r
              WHERE r.to_year_id = NEW.to_year_id AND app.depreciation_run_is_live(r.entry_id)) THEN
    RAISE EXCEPTION 'Салдата вече са пренесени: за нов пренос първо сторнирайте стария.'
      USING ERRCODE = '23505';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT ON app.carry_forward_run
  FOR EACH ROW EXECUTE FUNCTION app.guard_carry_forward_run();

ALTER TABLE app.carry_forward_run ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY carry_forward_run_select ON app.carry_forward_run FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY carry_forward_run_insert ON app.carry_forward_run FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));
GRANT SELECT, INSERT ON app.carry_forward_run TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.carry_forward_run
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

CREATE OR REPLACE FUNCTION app.check_entry_opening() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  e app.journal_entry%ROWTYPE;
  o app.journal_entry%ROWTYPE;
  fy app.fiscal_year%ROWTYPE;
BEGIN
  SELECT * INTO e FROM app.journal_entry WHERE id = NEW.id;
  IF e.status IS DISTINCT FROM 'posted'
     OR NOT EXISTS (SELECT 1 FROM app.journal_line WHERE entry_id = NEW.id AND is_opening) THEN
    RETURN NULL;
  END IF;
  IF e.reverses_entry_id IS NOT NULL THEN
    RETURN NULL; -- a reversal mirrors an opening entry that was allowed
  END IF;
  SELECT fy2.* INTO fy FROM app.period p JOIN app.fiscal_year fy2 ON fy2.id = p.fiscal_year_id
   WHERE p.id = e.period_id;
  IF NOT EXISTS (SELECT 1 FROM app.euro_conversion_run WHERE entry_id = e.id)
     AND NOT EXISTS (SELECT 1 FROM app.carry_forward_run r
                      WHERE r.entry_id = e.id AND r.to_year_id = fy.id)
     AND NOT EXISTS (SELECT 1 FROM app.import_run r
                      WHERE r.id = e.import_run_id AND r.opening_year_id = fy.id) THEN
    RAISE EXCEPTION 'Редове за начални салда се създават само от превалутирането, от преноса на салдата или от вноса на начални салда.'
      USING ERRCODE = '23514';
  END IF;
  IF e.entry_date <> fy.start_date THEN
    RAISE EXCEPTION 'Началните салда са с дата първия ден на годината (%).',
      to_char(fy.start_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
  END IF;
  -- Another opening entry of the year still in force?
  SELECT x.* INTO o FROM app.journal_entry x JOIN app.period p ON p.id = x.period_id
   WHERE p.fiscal_year_id = fy.id AND x.id <> e.id AND x.status = 'posted'
     AND x.reverses_entry_id IS NULL
     AND EXISTS (SELECT 1 FROM app.journal_line l WHERE l.entry_id = x.id AND l.is_opening)
     AND NOT EXISTS (SELECT 1 FROM app.journal_entry r WHERE r.reverses_entry_id = x.id)
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Годината вече има начални салда (статия № %). Първо я сторнирайте.', o.number
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION app.check_entry_analytics() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  e app.journal_entry%ROWTYPE;
  bad record;
BEGIN
  SELECT * INTO e FROM app.journal_entry WHERE id = NEW.id;
  IF e.status IS DISTINCT FROM 'posted' OR e.reverses_entry_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM app.euro_conversion_run WHERE entry_id = NEW.id)
     OR EXISTS (SELECT 1 FROM app.year_end_close WHERE entry_id = NEW.id)
     OR EXISTS (SELECT 1 FROM app.carry_forward_run WHERE entry_id = NEW.id) THEN
    RETURN NULL;
  END IF;
  SELECT l.line_no, a.code,
         a.needs_counterparty AND l.counterparty_id IS NULL AS no_cp,
         a.needs_document AND l.document_number IS NULL AS no_doc,
         a.needs_cost_object AND l.cost_object_id IS NULL AS no_obj
    INTO bad
    FROM app.journal_line l JOIN app.account a ON a.id = l.account_id
   WHERE l.entry_id = NEW.id
     AND ((a.needs_counterparty AND l.counterparty_id IS NULL)
       OR (a.needs_document AND l.document_number IS NULL)
       OR (a.needs_cost_object AND l.cost_object_id IS NULL))
   ORDER BY l.line_no LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Ред %: сметка % изисква %. Статията не е осчетоводена.', bad.line_no, bad.code,
      CASE WHEN bad.no_cp THEN 'контрагент' WHEN bad.no_doc THEN 'документ' ELSE 'обект' END
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;

-- migrate:down

CREATE OR REPLACE FUNCTION app.check_entry_opening() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  e app.journal_entry%ROWTYPE;
  o app.journal_entry%ROWTYPE;
  fy app.fiscal_year%ROWTYPE;
BEGIN
  SELECT * INTO e FROM app.journal_entry WHERE id = NEW.id;
  IF e.status IS DISTINCT FROM 'posted'
     OR NOT EXISTS (SELECT 1 FROM app.journal_line WHERE entry_id = NEW.id AND is_opening) THEN
    RETURN NULL;
  END IF;
  IF e.reverses_entry_id IS NOT NULL THEN
    RETURN NULL; -- a reversal mirrors an opening entry that was allowed
  END IF;
  SELECT fy2.* INTO fy FROM app.period p JOIN app.fiscal_year fy2 ON fy2.id = p.fiscal_year_id
   WHERE p.id = e.period_id;
  IF NOT EXISTS (SELECT 1 FROM app.euro_conversion_run WHERE entry_id = e.id)
     AND NOT EXISTS (SELECT 1 FROM app.import_run r
                      WHERE r.id = e.import_run_id AND r.opening_year_id = fy.id) THEN
    RAISE EXCEPTION 'Редове за начални салда се създават само от превалутирането или от вноса на начални салда.'
      USING ERRCODE = '23514';
  END IF;
  IF e.entry_date <> fy.start_date THEN
    RAISE EXCEPTION 'Началните салда са с дата първия ден на годината (%).',
      to_char(fy.start_date, 'DD.MM.YYYY') USING ERRCODE = '23514';
  END IF;
  -- Another opening entry of the year still in force?
  SELECT x.* INTO o FROM app.journal_entry x JOIN app.period p ON p.id = x.period_id
   WHERE p.fiscal_year_id = fy.id AND x.id <> e.id AND x.status = 'posted'
     AND x.reverses_entry_id IS NULL
     AND EXISTS (SELECT 1 FROM app.journal_line l WHERE l.entry_id = x.id AND l.is_opening)
     AND NOT EXISTS (SELECT 1 FROM app.journal_entry r WHERE r.reverses_entry_id = x.id)
   LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Годината вече има начални салда (статия № %). Първо я сторнирайте.', o.number
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;

CREATE OR REPLACE FUNCTION app.check_entry_analytics() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  e app.journal_entry%ROWTYPE;
  bad record;
BEGIN
  SELECT * INTO e FROM app.journal_entry WHERE id = NEW.id;
  IF e.status IS DISTINCT FROM 'posted' OR e.reverses_entry_id IS NOT NULL
     OR EXISTS (SELECT 1 FROM app.euro_conversion_run WHERE entry_id = NEW.id)
     OR EXISTS (SELECT 1 FROM app.year_end_close WHERE entry_id = NEW.id) THEN
    RETURN NULL;
  END IF;
  SELECT l.line_no, a.code,
         a.needs_counterparty AND l.counterparty_id IS NULL AS no_cp,
         a.needs_document AND l.document_number IS NULL AS no_doc,
         a.needs_cost_object AND l.cost_object_id IS NULL AS no_obj
    INTO bad
    FROM app.journal_line l JOIN app.account a ON a.id = l.account_id
   WHERE l.entry_id = NEW.id
     AND ((a.needs_counterparty AND l.counterparty_id IS NULL)
       OR (a.needs_document AND l.document_number IS NULL)
       OR (a.needs_cost_object AND l.cost_object_id IS NULL))
   ORDER BY l.line_no LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Ред %: сметка % изисква %. Статията не е осчетоводена.', bad.line_no, bad.code,
      CASE WHEN bad.no_cp THEN 'контрагент' WHEN bad.no_doc THEN 'документ' ELSE 'обект' END
      USING ERRCODE = '23514';
  END IF;
  RETURN NULL;
END
$$;

DROP TABLE app.carry_forward_run;
DROP FUNCTION app.guard_carry_forward_run();
