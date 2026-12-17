-- migrate:up
-- ============================================================================
-- Данъчен финансов резултат и корпоративен данък (docs/phase6-plan.md step 4, ADR-0039).
--   * tax_adjustment: manual increases and decreases of the accounting result of a year,
--     each with its legal basis (ЗКПО, чл. 22–24). The fixed asset ones (чл. 54, 66) are
--     computed from the register and are not stored here.
--   * tax_loss_opening: tax losses of years before the system (чл. 70), with what was
--     already deducted from them, in the currency of the loss year.
--   * tax_return: the tax result of a year as fixed when the tax is posted: the figures,
--     the losses deducted (per year of the loss) and the tax entry (none when the tax is
--     zero). Later years take the losses and their deductions from here. Revoked by
--     reversing the entry or, without an entry, by setting revoked_at; a year has at most
--     one live tax_return and one is not revoked while a later year has a live one.
-- ============================================================================
CREATE TABLE app.tax_adjustment (
  office_id      uuid NOT NULL,
  company_id     uuid NOT NULL,
  id             uuid NOT NULL DEFAULT gen_random_uuid(),
  fiscal_year_id uuid NOT NULL REFERENCES app.fiscal_year (id),
  direction      text NOT NULL CHECK (direction IN ('increase', 'decrease')),
  difference     text NOT NULL CHECK (difference IN ('permanent', 'temporary', 'other')),
  amount         numeric(18, 2) NOT NULL CHECK (amount > 0),
  legal_basis    text NOT NULL CHECK (length(trim(legal_basis)) BETWEEN 1 AND 200),
  description    text NOT NULL DEFAULT '' CHECK (length(description) <= 500),
  created_by     uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at     timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT
);
CREATE INDEX tax_adjustment_year_idx ON app.tax_adjustment (company_id, fiscal_year_id);

CREATE TABLE app.tax_loss_opening (
  office_id   uuid NOT NULL,
  company_id  uuid NOT NULL,
  id          uuid NOT NULL DEFAULT gen_random_uuid(),
  loss_year   int NOT NULL CHECK (loss_year BETWEEN 2000 AND 2100),
  currency    app.ledger_currency NOT NULL,
  amount      numeric(18, 2) NOT NULL CHECK (amount > 0),
  used_before numeric(18, 2) NOT NULL DEFAULT 0 CHECK (used_before >= 0 AND used_before <= amount),
  note        text NOT NULL DEFAULT '' CHECK (length(note) <= 500),
  created_by  uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at  timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (company_id, loss_year),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT
);

CREATE TABLE app.tax_return (
  office_id          uuid NOT NULL,
  company_id         uuid NOT NULL,
  id                 uuid NOT NULL DEFAULT gen_random_uuid(),
  fiscal_year_id     uuid NOT NULL REFERENCES app.fiscal_year (id),
  accounting_result  numeric(18, 2) NOT NULL,
  increases          numeric(18, 2) NOT NULL,
  decreases          numeric(18, 2) NOT NULL,
  loss_deducted      jsonb NOT NULL DEFAULT '[]',
  tax_result         numeric(18, 2) NOT NULL,
  rate_percent       numeric(9, 4) NOT NULL,
  tax_amount         numeric(18, 2) NOT NULL CHECK (tax_amount >= 0),
  expense_account_id uuid,
  payable_account_id uuid,
  entry_id           uuid UNIQUE,
  revoked_at         timestamptz,
  created_by         uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at         timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  CHECK ((tax_amount = 0) = (entry_id IS NULL)),
  CHECK (entry_id IS NULL OR (expense_account_id IS NOT NULL AND payable_account_id IS NOT NULL)),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, expense_account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, payable_account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, entry_id) REFERENCES app.journal_entry (office_id, company_id, id)
);
CREATE INDEX tax_return_year_idx ON app.tax_return (company_id, fiscal_year_id);

-- Live: not revoked and its entry (if any) not reversed.
CREATE FUNCTION app.tax_return_is_live(r app.tax_return) RETURNS boolean
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT r.revoked_at IS NULL AND (r.entry_id IS NULL OR app.depreciation_run_is_live(r.entry_id))
$$;

-- The year of a live tax_return of the company after p_year, if any.
CREATE FUNCTION app.tax_return_later(p_company uuid, p_year int) RETURNS int
LANGUAGE sql STABLE SECURITY DEFINER SET search_path = pg_catalog, app AS $$
  SELECT min(fy.year) FROM app.tax_return r JOIN app.fiscal_year fy ON fy.id = r.fiscal_year_id
   WHERE r.company_id = p_company AND fy.year > p_year AND app.tax_return_is_live(r)
$$;

CREATE FUNCTION app.guard_tax_return() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  fy app.fiscal_year%ROWTYPE;
  e app.journal_entry%ROWTYPE;
  v_later int;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tax_return'), hashtext(NEW.company_id::text));
  SELECT * INTO fy FROM app.fiscal_year WHERE id = NEW.fiscal_year_id;
  IF fy.company_id IS DISTINCT FROM NEW.company_id THEN
    RAISE EXCEPTION 'Годината не е на тази фирма.' USING ERRCODE = '23514';
  END IF;
  IF TG_OP = 'UPDATE' THEN
    IF (to_jsonb(NEW) - 'revoked_at') IS DISTINCT FROM (to_jsonb(OLD) - 'revoked_at')
       OR OLD.revoked_at IS NOT NULL OR NEW.revoked_at IS NULL THEN
      RAISE EXCEPTION 'Данъчният резултат не се променя: отменете го и го запишете отново.'
        USING ERRCODE = '23514';
    END IF;
  ELSE
    IF NEW.revoked_at IS NOT NULL THEN
      RAISE EXCEPTION 'Нов данъчен резултат не може да е отменен.' USING ERRCODE = '23514';
    END IF;
    IF NEW.entry_id IS NOT NULL THEN
      SELECT * INTO e FROM app.journal_entry WHERE id = NEW.entry_id;
      IF e.entry_date <> fy.end_date OR e.reverses_entry_id IS NOT NULL THEN
        RAISE EXCEPTION 'Статията за данъка е към последния ден на годината.' USING ERRCODE = '23514';
      END IF;
    END IF;
    IF EXISTS (SELECT 1 FROM app.tax_return r
                WHERE r.fiscal_year_id = NEW.fiscal_year_id AND app.tax_return_is_live(r)) THEN
      RAISE EXCEPTION 'Данъчният резултат за % г. вече е записан: първо го отменете.', fy.year
        USING ERRCODE = '23505';
    END IF;
  END IF;
  v_later := app.tax_return_later(NEW.company_id, fy.year);
  IF v_later IS NOT NULL THEN
    RAISE EXCEPTION 'Има записан данъчен резултат за % г.: първо отменете него.', v_later
      USING ERRCODE = '23514';
  END IF;
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON app.tax_return
  FOR EACH ROW EXECUTE FUNCTION app.guard_tax_return();

-- Adjustments of a year with a live tax result, and opening losses once any tax result is
-- live, are fixed: revoke the result first.
CREATE FUNCTION app.guard_tax_inputs() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  r record := CASE WHEN TG_OP = 'DELETE' THEN OLD ELSE NEW END;
BEGIN
  PERFORM pg_advisory_xact_lock(hashtext('tax_return'), hashtext(r.company_id::text));
  IF TG_TABLE_NAME = 'tax_adjustment' THEN
    IF EXISTS (SELECT 1 FROM app.tax_return t
                WHERE t.fiscal_year_id = r.fiscal_year_id AND app.tax_return_is_live(t)) THEN
      RAISE EXCEPTION 'Данъчният резултат за годината е записан: първо го отменете.'
        USING ERRCODE = '23514';
    END IF;
    IF NOT EXISTS (SELECT 1 FROM app.fiscal_year fy
                    WHERE fy.id = r.fiscal_year_id AND fy.company_id = r.company_id) THEN
      RAISE EXCEPTION 'Годината не е на тази фирма.' USING ERRCODE = '23514';
    END IF;
  ELSIF EXISTS (SELECT 1 FROM app.tax_return t
                 JOIN app.fiscal_year fy ON fy.id = t.fiscal_year_id
                WHERE t.company_id = r.company_id AND fy.year > r.loss_year
                  AND app.tax_return_is_live(t)) THEN
    RAISE EXCEPTION 'Има записан данъчен резултат след % г.: първо го отменете.', r.loss_year
      USING ERRCODE = '23514';
  ELSIF EXISTS (SELECT 1 FROM app.fiscal_year fy
                 WHERE fy.company_id = r.company_id AND fy.year = r.loss_year
                   AND EXISTS (SELECT 1 FROM app.tax_return t
                                WHERE t.fiscal_year_id = fy.id AND app.tax_return_is_live(t))) THEN
    RAISE EXCEPTION 'Загубата за % г. идва от записания данъчен резултат.', r.loss_year
      USING ERRCODE = '23514';
  END IF;
  RETURN r;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR DELETE ON app.tax_adjustment
  FOR EACH ROW EXECUTE FUNCTION app.guard_tax_inputs();
CREATE TRIGGER guard BEFORE INSERT OR DELETE ON app.tax_loss_opening
  FOR EACH ROW EXECUTE FUNCTION app.guard_tax_inputs();

ALTER TABLE app.tax_adjustment ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tax_adjustment_select ON app.tax_adjustment FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY tax_adjustment_insert ON app.tax_adjustment FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()));
CREATE POLICY tax_adjustment_delete ON app.tax_adjustment FOR DELETE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()));
GRANT SELECT, INSERT, DELETE ON app.tax_adjustment TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.tax_adjustment
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
ALTER TABLE app.tax_loss_opening ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tax_loss_opening_select ON app.tax_loss_opening FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY tax_loss_opening_insert ON app.tax_loss_opening FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()));
CREATE POLICY tax_loss_opening_delete ON app.tax_loss_opening FOR DELETE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()));
GRANT SELECT, INSERT, DELETE ON app.tax_loss_opening TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.tax_loss_opening
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
ALTER TABLE app.tax_return ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY tax_return_select ON app.tax_return FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY tax_return_insert ON app.tax_return FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()));
CREATE POLICY tax_return_update ON app.tax_return FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()));
GRANT SELECT, INSERT, UPDATE (revoked_at) ON app.tax_return TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.tax_return
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TABLE app.tax_loss_opening;
DROP TABLE app.tax_adjustment;
DROP FUNCTION app.guard_tax_inputs();
DROP TRIGGER guard ON app.tax_return;
DROP FUNCTION app.guard_tax_return();
DROP FUNCTION app.tax_return_later(uuid, int);
DROP FUNCTION app.tax_return_is_live(app.tax_return);
DROP TABLE app.tax_return;
