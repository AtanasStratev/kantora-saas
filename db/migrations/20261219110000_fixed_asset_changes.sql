-- migrate:up

-- ============================================================================
-- ДМА: промени по актива (docs/phase5-plan.md step 6, ADR-0034).
--   * fixed_asset_change: what happened to an asset after it was put in use. The plans
--     are recomputed from the asset and its changes (packages/domain/src/depreciation.ts).
--       improvement  — a subsequent cost (amount; optionally a new useful life);
--       revision     — a new useful life and/or residual value;
--       suspend      — out of use; resume — back in use;
--       tax_rate     — the tax norm from the year of the date on (dated 1 January).
--   * Amounts are in the books' currency of the change date (BGN to 2025, EUR from 2026).
--   * Prospective (СС 4, т. 7.2): a change cannot reach back into a month already
--     accrued; it takes effect from the month after its date. The same rule lets a change
--     be removed only while no accrual came after it.
--   * Suspensions and resumptions alternate and are added in date order.
-- ============================================================================

CREATE TABLE app.fixed_asset_change (
  office_id          uuid NOT NULL,
  company_id         uuid NOT NULL,
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  asset_id           uuid NOT NULL,
  kind               text NOT NULL
                     CHECK (kind IN ('improvement', 'revision', 'suspend', 'resume', 'tax_rate')),
  change_date        date NOT NULL,
  amount             numeric(19, 2) CHECK (amount > 0),
  currency           app.ledger_currency,
  useful_life_months integer CHECK (useful_life_months BETWEEN 1 AND 1200),
  residual_value     numeric(19, 2) CHECK (residual_value >= 0),
  tax_rate           numeric(7, 4) CHECK (tax_rate > 0 AND tax_rate <= 100),
  document           text CHECK (document IS NULL OR length(document) <= 200),
  created_by         uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, asset_id) REFERENCES app.fixed_asset (office_id, company_id, id),
  CONSTRAINT fixed_asset_change_fields CHECK (CASE kind
    WHEN 'improvement' THEN amount IS NOT NULL AND residual_value IS NULL AND tax_rate IS NULL
    WHEN 'revision' THEN amount IS NULL AND tax_rate IS NULL
                         AND (useful_life_months IS NOT NULL OR residual_value IS NOT NULL)
    WHEN 'tax_rate' THEN tax_rate IS NOT NULL AND amount IS NULL AND residual_value IS NULL
                         AND useful_life_months IS NULL
                         AND extract(month FROM change_date) = 1 AND extract(day FROM change_date) = 1
    ELSE amount IS NULL AND residual_value IS NULL AND tax_rate IS NULL AND useful_life_months IS NULL
  END),
  -- A currency goes with an amount or a residual value, and it is the era's.
  CONSTRAINT fixed_asset_change_currency CHECK (
    (currency IS NULL) = (amount IS NULL AND residual_value IS NULL)
    AND (currency IS NULL OR currency = CASE WHEN change_date < DATE '2026-01-01'
                                             THEN 'BGN' ELSE 'EUR' END::app.ledger_currency)
  )
);
CREATE INDEX fixed_asset_change_asset_idx ON app.fixed_asset_change (company_id, asset_id, change_date);
CREATE UNIQUE INDEX fixed_asset_change_tax_rate_year
  ON app.fixed_asset_change (asset_id, change_date) WHERE kind = 'tax_rate';

-- The last month with a live accrual of the asset (its last day), or NULL.
CREATE FUNCTION app.fixed_asset_accrued_until(p_asset_id uuid) RETURNS date
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT max(p.end_date)
    FROM app.depreciation_line l
    JOIN app.depreciation_run r ON r.id = l.run_id
    JOIN app.period p ON p.id = r.period_id
   WHERE l.asset_id = p_asset_id AND app.depreciation_run_is_live(r.entry_id)
$$;

CREATE FUNCTION app.guard_fixed_asset_change() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  c app.fixed_asset_change%ROWTYPE;
  a app.fixed_asset%ROWTYPE;
  v_until date;
  v_last record;
BEGIN
  c := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
  PERFORM pg_advisory_xact_lock(hashtext('depreciation_run'), hashtext(c.company_id::text));
  SELECT * INTO a FROM app.fixed_asset WHERE id = c.asset_id;
  IF TG_OP = 'INSERT' THEN
    IF a.put_in_use_date IS NULL OR c.change_date < a.put_in_use_date THEN
      RAISE EXCEPTION 'Промяната е след въвеждането на актива в употреба.' USING ERRCODE = '23514';
    END IF;
  END IF;
  IF c.kind <> 'tax_rate' THEN
    v_until := app.fixed_asset_accrued_until(c.asset_id);
    IF v_until IS NOT NULL AND date_trunc('month', c.change_date) < date_trunc('month', v_until) THEN
      RAISE EXCEPTION 'Амортизацията е начислена до %: промяната е за напред, от този месец нататък.',
        to_char(v_until, 'MM.YYYY') USING ERRCODE = '23514';
    END IF;
  END IF;
  IF c.kind IN ('suspend', 'resume') THEN
    SELECT kind, change_date INTO v_last FROM app.fixed_asset_change
     WHERE asset_id = c.asset_id AND kind IN ('suspend', 'resume') AND id <> c.id
     ORDER BY change_date DESC, created_at DESC LIMIT 1;
    IF TG_OP = 'INSERT' THEN
      IF FOUND AND c.change_date < v_last.change_date THEN
        RAISE EXCEPTION 'Спиране и възобновяване се въвеждат по реда на датите.' USING ERRCODE = '23514';
      END IF;
      IF c.kind = 'suspend' AND FOUND AND v_last.kind = 'suspend' THEN
        RAISE EXCEPTION 'Начисляването вече е спряно.' USING ERRCODE = '23514';
      END IF;
      IF c.kind = 'resume' AND (NOT FOUND OR v_last.kind = 'resume') THEN
        RAISE EXCEPTION 'Начисляването не е спряно.' USING ERRCODE = '23514';
      END IF;
    ELSIF FOUND AND (v_last.change_date > c.change_date) THEN
      RAISE EXCEPTION 'Първо премахнете по-късното спиране или възобновяване.' USING ERRCODE = '23514';
    END IF;
  END IF;
  RETURN CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR DELETE ON app.fixed_asset_change
  FOR EACH ROW EXECUTE FUNCTION app.guard_fixed_asset_change();

-- The asset's date of use stays before its changes.
CREATE FUNCTION app.guard_fixed_asset_change_dates() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
BEGIN
  IF NEW.put_in_use_date IS DISTINCT FROM OLD.put_in_use_date
     AND EXISTS (SELECT 1 FROM app.fixed_asset_change
                  WHERE asset_id = NEW.id
                    AND (NEW.put_in_use_date IS NULL OR change_date < NEW.put_in_use_date)) THEN
    RAISE EXCEPTION 'Активът има промени преди новата дата на въвеждане в употреба.'
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER change_dates BEFORE UPDATE ON app.fixed_asset
  FOR EACH ROW EXECUTE FUNCTION app.guard_fixed_asset_change_dates();

ALTER TABLE app.fixed_asset_change ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY fixed_asset_change_select ON app.fixed_asset_change FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY fixed_asset_change_insert ON app.fixed_asset_change FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting()));
CREATE POLICY fixed_asset_change_delete ON app.fixed_asset_change FOR DELETE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()));
-- Not changed in place: a wrong change is removed (while nothing was accrued after it).
GRANT SELECT, INSERT, DELETE ON app.fixed_asset_change TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.fixed_asset_change
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TRIGGER change_dates ON app.fixed_asset;
DROP FUNCTION app.guard_fixed_asset_change_dates();
DROP TABLE app.fixed_asset_change;
DROP FUNCTION app.guard_fixed_asset_change();
DROP FUNCTION app.fixed_asset_accrued_until(uuid);
