-- migrate:up

-- ============================================================================
-- ДМА: отписване (docs/phase5-plan.md step 7, ADR-0035).
--   * fixed_asset_disposal: the asset leaves the books on disposal_date (sale, scrapping,
--     shortage; СС 16, т. 11). One ordinary posted entry on that date writes it off:
--       Дт the asset's depreciation account — the accumulated depreciation of the plan up
--          to the month of the disposal (СС 4, т. 6.2: that month is still depreciated
--          and is charged by the monthly accrual as usual);
--       Дт account_id (the policy's disposal account by default) — the book value;
--       Кт the asset's account — the cost with the improvements.
--     The proceeds of a sale are posted with its invoice, not here.
--   * Undone by reversing the entry; a disposal whose entry is reversed no longer counts.
--   * A disposed asset is locked: no changes and no corrections (undo the disposal first).
--   * No live accrual of the asset may come after the month of the disposal.
-- ============================================================================

CREATE TABLE app.fixed_asset_disposal (
  office_id      uuid NOT NULL,
  company_id     uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  asset_id       uuid NOT NULL,
  kind           text NOT NULL CHECK (kind IN ('sale', 'scrap', 'shortage')),
  disposal_date  date NOT NULL,
  account_id     uuid NOT NULL,
  entry_id       uuid NOT NULL UNIQUE,
  document       text CHECK (document IS NULL OR length(document) <= 200),
  created_by     uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, asset_id) REFERENCES app.fixed_asset (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, entry_id) REFERENCES app.journal_entry (office_id, company_id, id)
);
CREATE INDEX fixed_asset_disposal_asset_idx ON app.fixed_asset_disposal (company_id, asset_id);

-- The date of the asset's live disposal, or NULL.
CREATE FUNCTION app.fixed_asset_disposed_on(p_asset_id uuid) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT max(d.disposal_date) FROM app.fixed_asset_disposal d
   WHERE d.asset_id = p_asset_id AND app.depreciation_run_is_live(d.entry_id)
$$;

CREATE FUNCTION app.guard_fixed_asset_disposal() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  e app.journal_entry%ROWTYPE;
  a app.fixed_asset%ROWTYPE;
  v_until date;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('depreciation_run'), hashtext(NEW.company_id::text));
  SELECT * INTO e FROM app.journal_entry WHERE id = NEW.entry_id;
  IF e.entry_date <> NEW.disposal_date OR e.reverses_entry_id IS NOT NULL THEN
    RAISE EXCEPTION 'Отписването е статия към датата на отписване.' USING ERRCODE = '23514';
  END IF;
  SELECT * INTO a FROM app.fixed_asset WHERE id = NEW.asset_id;
  IF NEW.disposal_date < a.acquisition_date THEN
    RAISE EXCEPTION 'Датата на отписване е преди придобиването.' USING ERRCODE = '23514';
  END IF;
  IF app.fixed_asset_disposed_on(NEW.asset_id) IS NOT NULL THEN
    RAISE EXCEPTION 'Активът вече е отписан.' USING ERRCODE = '23505';
  END IF;
  v_until := app.fixed_asset_accrued_until(NEW.asset_id);
  IF v_until IS NOT NULL AND date_trunc('month', v_until) > date_trunc('month', NEW.disposal_date) THEN
    RAISE EXCEPTION 'Амортизацията на актива е начислена до %: първо отменете начисленията след месеца на отписването.',
      to_char(v_until, 'MM.YYYY') USING ERRCODE = '23514';
  END IF;
  IF EXISTS (SELECT 1 FROM app.fixed_asset_change
              WHERE asset_id = NEW.asset_id AND kind <> 'tax_rate'
                AND change_date > NEW.disposal_date) THEN
    RAISE EXCEPTION 'Активът има промени след датата на отписване.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT ON app.fixed_asset_disposal
  FOR EACH ROW EXECUTE FUNCTION app.guard_fixed_asset_disposal();

-- A disposed asset is not corrected...
CREATE FUNCTION app.guard_fixed_asset_disposed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF app.fixed_asset_disposed_on(OLD.id) IS NOT NULL THEN
    RAISE EXCEPTION 'Активът е отписан: за поправка първо отменете отписването.' USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER disposed BEFORE UPDATE ON app.fixed_asset
  FOR EACH ROW EXECUTE FUNCTION app.guard_fixed_asset_disposed();

-- ...and takes no changes but the tax norm (it may stay in the tax plan, чл. 60, ал. 3).
CREATE FUNCTION app.guard_fixed_asset_change_disposed() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  c app.fixed_asset_change%ROWTYPE;
BEGIN
  c := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  IF c.kind <> 'tax_rate' AND app.fixed_asset_disposed_on(c.asset_id) IS NOT NULL THEN
    RAISE EXCEPTION 'Активът е отписан: за промяна първо отменете отписването.' USING ERRCODE = '23514';
  END IF;
  RETURN c;
END
$$;
CREATE TRIGGER disposed BEFORE INSERT OR DELETE ON app.fixed_asset_change
  FOR EACH ROW EXECUTE FUNCTION app.guard_fixed_asset_change_disposed();

ALTER TABLE app.fixed_asset_disposal ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY fixed_asset_disposal_select ON app.fixed_asset_disposal FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY fixed_asset_disposal_insert ON app.fixed_asset_disposal FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting())
              AND created_by = (SELECT app.current_user_id()));
-- A record of what was posted: never changed or deleted (the entry is reversed).
GRANT SELECT, INSERT ON app.fixed_asset_disposal TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.fixed_asset_disposal
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TRIGGER disposed ON app.fixed_asset_change;
DROP FUNCTION app.guard_fixed_asset_change_disposed();
DROP TRIGGER disposed ON app.fixed_asset;
DROP FUNCTION app.guard_fixed_asset_disposed();
DROP TABLE app.fixed_asset_disposal;
DROP FUNCTION app.guard_fixed_asset_disposal();
DROP FUNCTION app.fixed_asset_disposed_on(uuid);
