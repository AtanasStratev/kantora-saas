-- migrate:up

-- ============================================================================
-- ДМА: месечно начисляване на амортизациите (docs/phase5-plan.md step 5, ADR-0033).
--   * depreciation_run: one accrual of one month = one ordinary posted entry dated the
--     period's last day (Dt = Кт, locked periods and reversal all apply). Undone by
--     reversing the entry (app.reverse_entry); a run whose entry is reversed no longer
--     counts.
--   * depreciation_line: what the run charged each asset, in the currency of the books
--     of the period's year. The accumulated depreciation of an asset is the sum of its
--     lines in runs not reversed (the plan itself is derived, docs/data-model.md).
--   * Order: one live run per month; none for a month before a live run of a later
--     month; a run is reversed only when no later month has a live run.
--   * After a live accrual the values the plan is built on are locked on the asset.
-- ============================================================================

CREATE TABLE app.depreciation_run (
  office_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  period_id   uuid NOT NULL,
  entry_id    uuid NOT NULL UNIQUE,
  created_by  uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, period_id) REFERENCES app.period (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, entry_id) REFERENCES app.journal_entry (office_id, company_id, id)
);
CREATE INDEX depreciation_run_period_idx ON app.depreciation_run (company_id, period_id);

CREATE TABLE app.depreciation_line (
  office_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  run_id      uuid NOT NULL,
  asset_id    uuid NOT NULL,
  amount      numeric(19, 2) NOT NULL CHECK (amount > 0),
  currency    app.ledger_currency NOT NULL,
  months      smallint NOT NULL CHECK (months > 0),
  PRIMARY KEY (id),
  UNIQUE (run_id, asset_id),
  FOREIGN KEY (office_id, company_id, run_id) REFERENCES app.depreciation_run (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, asset_id) REFERENCES app.fixed_asset (office_id, company_id, id)
);
CREATE INDEX depreciation_line_asset_idx ON app.depreciation_line (company_id, asset_id);

-- A run is live while its entry is not reversed.
CREATE FUNCTION app.depreciation_run_is_live(p_entry_id uuid) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT NOT EXISTS (SELECT 1 FROM app.journal_entry WHERE reverses_entry_id = p_entry_id)
$$;

-- The run belongs to an entry of its period dated the last day; one live run per month and
-- none before a live run of a later month. Runs of a company are serialized.
CREATE FUNCTION app.guard_depreciation_run() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  e app.journal_entry%ROWTYPE;
  p app.period%ROWTYPE;
  later record;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('depreciation_run'), hashtext(NEW.company_id::text));
  SELECT * INTO e FROM app.journal_entry WHERE id = NEW.entry_id;
  SELECT * INTO p FROM app.period WHERE id = NEW.period_id;
  IF e.period_id <> NEW.period_id OR e.entry_date <> p.end_date OR e.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'Начисляването е статия към последния ден на месеца.' USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM app.depreciation_run r
              WHERE r.company_id = NEW.company_id AND r.period_id = NEW.period_id
                AND app.depreciation_run_is_live(r.entry_id)) THEN
    RAISE EXCEPTION 'Амортизациите за този месец вече са начислени. За ново начисляване първо отменете старото.'
      USING ERRCODE = '23505';
  END IF;
  SELECT lp.month, fy.year INTO later
    FROM app.depreciation_run r
    JOIN app.period lp ON lp.id = r.period_id
    JOIN app.fiscal_year fy ON fy.id = lp.fiscal_year_id
   WHERE r.company_id = NEW.company_id AND lp.end_date > p.end_date
     AND app.depreciation_run_is_live(r.entry_id)
   ORDER BY lp.end_date DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Вече има начисляване за %/%: по-ранен месец не може да се начисли след него.',
      lpad(later.month::text, 2, '0'), later.year USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT ON app.depreciation_run
  FOR EACH ROW EXECUTE FUNCTION app.guard_depreciation_run();

-- A line is in the currency of the books of the run's year.
CREATE FUNCTION app.guard_depreciation_line() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_currency app.ledger_currency;
BEGIN
  SELECT fy.ledger_currency INTO v_currency
    FROM app.depreciation_run r
    JOIN app.period p ON p.id = r.period_id
    JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id
   WHERE r.id = NEW.run_id;
  IF NEW.currency <> v_currency THEN
    RAISE EXCEPTION 'Амортизацията е във валутата на книгите за годината (%).', v_currency
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT ON app.depreciation_line
  FOR EACH ROW EXECUTE FUNCTION app.guard_depreciation_line();

-- Reversing an accrual (from the assets screen or the journal): only the latest live one.
CREATE FUNCTION app.guard_depreciation_reversal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  v_end date;
  later record;
BEGIN
  SELECT p.end_date INTO v_end
    FROM app.depreciation_run r JOIN app.period p ON p.id = r.period_id
   WHERE r.entry_id = NEW.reverses_entry_id;
  IF NOT FOUND THEN
    RETURN NEW;
  END IF;
  PERFORM pg_advisory_xact_lock(hashtext('depreciation_run'), hashtext(NEW.company_id::text));
  SELECT lp.month, fy.year INTO later
    FROM app.depreciation_run r
    JOIN app.period lp ON lp.id = r.period_id
    JOIN app.fiscal_year fy ON fy.id = lp.fiscal_year_id
   WHERE r.company_id = NEW.company_id AND lp.end_date > v_end
     AND app.depreciation_run_is_live(r.entry_id)
   ORDER BY lp.end_date DESC LIMIT 1;
  IF FOUND THEN
    RAISE EXCEPTION 'Първо отменете начисляването за %/%: амортизациите се отменят от последния месец назад.',
      lpad(later.month::text, 2, '0'), later.year USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER depreciation_reversal BEFORE INSERT ON app.journal_entry
  FOR EACH ROW WHEN (NEW.reverses_entry_id IS NOT NULL)
  EXECUTE FUNCTION app.guard_depreciation_reversal();

-- The values the plan is built on are locked while the asset has a live accrual.
CREATE FUNCTION app.guard_fixed_asset_depreciated() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF (NEW.group_id, NEW.acquisition_date, NEW.put_in_use_date, NEW.cost, NEW.currency,
      NEW.residual_value, NEW.useful_life_months, NEW.asset_account_id,
      NEW.depreciation_account_id, NEW.expense_account_id)
     IS DISTINCT FROM
     (OLD.group_id, OLD.acquisition_date, OLD.put_in_use_date, OLD.cost, OLD.currency,
      OLD.residual_value, OLD.useful_life_months, OLD.asset_account_id,
      OLD.depreciation_account_id, OLD.expense_account_id)
     AND EXISTS (SELECT 1 FROM app.depreciation_line l
                   JOIN app.depreciation_run r ON r.id = l.run_id
                  WHERE l.asset_id = OLD.id AND app.depreciation_run_is_live(r.entry_id)) THEN
    RAISE EXCEPTION 'Активът има начислена амортизация: групата, датите, стойностите и полезният живот вече не се променят.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER depreciated BEFORE UPDATE ON app.fixed_asset
  FOR EACH ROW EXECUTE FUNCTION app.guard_fixed_asset_depreciated();

ALTER TABLE app.depreciation_run ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.depreciation_line ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY depreciation_run_select ON app.depreciation_run FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY depreciation_run_insert ON app.depreciation_run FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));
CREATE POLICY depreciation_line_select ON app.depreciation_line FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY depreciation_line_insert ON app.depreciation_line FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));
-- A record of what was posted: never changed or deleted (the entry is reversed).
GRANT SELECT, INSERT ON app.depreciation_run, app.depreciation_line TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.depreciation_run
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.depreciation_line
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TRIGGER depreciated ON app.fixed_asset;
DROP FUNCTION app.guard_fixed_asset_depreciated();
DROP TRIGGER depreciation_reversal ON app.journal_entry;
DROP FUNCTION app.guard_depreciation_reversal();
DROP TABLE app.depreciation_line;
DROP TABLE app.depreciation_run;
DROP FUNCTION app.guard_depreciation_line();
DROP FUNCTION app.guard_depreciation_run();
DROP FUNCTION app.depreciation_run_is_live(uuid);
