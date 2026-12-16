-- migrate:up

-- ============================================================================
-- ДМА: регистър на активите (docs/phase5-plan.md step 3, ADR-0031).
--   * fixed_asset: one asset of the company, in one group (asset_group, ADR-0030).
--   * The asset keeps the accounts of its group as they were when it was entered (or
--     moved to another group): a later change of the group does not touch assets already
--     registered. The trigger copies them; the client cannot choose them.
--   * The cost is in the currency of the books in the year of acquisition (BGN up to 2025,
--     EUR from 2026, as app.fiscal_year): an asset bought in 2025 keeps its lev cost; the
--     conversion into euro is done in packages/domain/rounding.ts (step 4).
--   * The register does not post: the purchase is posted from its invoice (Дт 20x).
--     The register is reconciled with the 20x accounts in step 9.
--   * Depreciation starts from put_in_use_date; NULL means not yet in use.
--   * tax_category NULL: not a tax depreciable asset (ЗКПО чл. 50–51); the value threshold
--     is checked in packages/db/src/fixed-assets.ts against legal_parameter.
-- ============================================================================
CREATE TABLE app.fixed_asset (
  office_id               uuid NOT NULL,
  company_id              uuid NOT NULL,
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  inventory_no            text NOT NULL CHECK (length(trim(inventory_no)) BETWEEN 1 AND 30),
  name                    text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 200),
  group_id                uuid NOT NULL,
  asset_account_id        uuid NOT NULL,
  depreciation_account_id uuid NOT NULL,
  expense_account_id      uuid NOT NULL,
  acquisition_date        date NOT NULL,
  put_in_use_date         date,
  cost                    numeric(19, 2) NOT NULL CHECK (cost > 0),
  currency                app.ledger_currency NOT NULL,
  residual_value          numeric(19, 2) NOT NULL DEFAULT 0 CHECK (residual_value >= 0),
  useful_life_months      integer NOT NULL CHECK (useful_life_months BETWEEN 1 AND 1200),
  tax_category            smallint CHECK (tax_category BETWEEN 1 AND 7),
  document                text CHECK (document IS NULL OR length(document) <= 200),
  counterparty_id         uuid,
  created_by              uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  created_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  UNIQUE (company_id, inventory_no),
  CHECK (put_in_use_date IS NULL OR put_in_use_date >= acquisition_date),
  CHECK (residual_value < cost),
  CONSTRAINT fixed_asset_currency_by_era CHECK (
    (acquisition_date < DATE '2026-01-01' AND currency = 'BGN')
    OR (acquisition_date >= DATE '2026-01-01' AND currency = 'EUR')
  ),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, group_id) REFERENCES app.asset_group (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, asset_account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, depreciation_account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, expense_account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, counterparty_id) REFERENCES app.counterparty (office_id, company_id, id)
);
CREATE INDEX fixed_asset_group_idx ON app.fixed_asset (company_id, group_id);

-- Copies the group's accounts on insert and on a change of group; an inactive group takes
-- no new assets.
CREATE FUNCTION app.fixed_asset_from_group() RETURNS trigger
LANGUAGE plpgsql SET search_path = pg_catalog, app AS $$
DECLARE
  g app.asset_group;
BEGIN
  IF TG_OP = 'UPDATE' AND NEW.group_id = OLD.group_id THEN
    NEW.asset_account_id := OLD.asset_account_id;
    NEW.depreciation_account_id := OLD.depreciation_account_id;
    NEW.expense_account_id := OLD.expense_account_id;
    RETURN NEW;
  END IF;
  SELECT * INTO g FROM app.asset_group
  WHERE office_id = NEW.office_id AND company_id = NEW.company_id AND id = NEW.group_id;
  IF NOT FOUND THEN
    RAISE EXCEPTION 'Групата не е намерена.' USING ERRCODE = 'foreign_key_violation';
  END IF;
  IF NOT g.is_active THEN
    RAISE EXCEPTION 'Групата е неактивна и не приема нови активи.' USING ERRCODE = 'check_violation';
  END IF;
  NEW.asset_account_id := g.asset_account_id;
  NEW.depreciation_account_id := g.depreciation_account_id;
  NEW.expense_account_id := g.expense_account_id;
  RETURN NEW;
END
$$;
CREATE TRIGGER from_group BEFORE INSERT OR UPDATE ON app.fixed_asset
  FOR EACH ROW EXECUTE FUNCTION app.fixed_asset_from_group();

ALTER TABLE app.fixed_asset ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;

CREATE POLICY fixed_asset_select ON app.fixed_asset FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY fixed_asset_insert ON app.fixed_asset FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_post_accounting())
              AND created_by = (SELECT app.current_user_id()));
CREATE POLICY fixed_asset_update ON app.fixed_asset FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_post_accounting()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id()));

-- No DELETE: an asset entered by mistake is corrected; removal comes with the disposal
-- rules (step 7).
GRANT SELECT, INSERT, UPDATE ON app.fixed_asset TO app_user;

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.fixed_asset
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TABLE app.fixed_asset;
DROP FUNCTION app.fixed_asset_from_group();
