-- migrate:up

-- ============================================================================
-- ДМА: настройки (docs/phase5-plan.md step 2, ADR-0030).
--   * asset_group: a group of similar assets (СС 4, т. 5.3: one method per group) with the
--     accounts it posts to, chosen from the chart (no numbers in code): the asset, its
--     accumulated depreciation and the depreciation expense. Defaults for new assets: the
--     tax category of ЗКПО чл. 55 (NULL: not a tax depreciable asset, e.g. land) and the
--     useful life in months.
--   * asset_setting: the company's accounting policy for assets: its own materiality
--     threshold (ЗКПО чл. 50–51 take the lower of it and the legal one), when tax
--     depreciation starts (ЗКПО чл. 58, ал. 1: the month the asset is put in use or the
--     next one; the company chooses), and the account for the book value written off.
-- Accounting depreciation always starts the month after (СС 4, т. 6.1): not a setting.
-- ============================================================================
CREATE TABLE app.asset_group (
  office_id               uuid NOT NULL,
  company_id              uuid NOT NULL,
  id                      uuid NOT NULL DEFAULT gen_random_uuid(),
  name                    text NOT NULL CHECK (length(trim(name)) BETWEEN 1 AND 100),
  kind                    text NOT NULL CHECK (kind IN ('tangible', 'intangible')),
  asset_account_id        uuid NOT NULL,
  depreciation_account_id uuid NOT NULL,
  expense_account_id      uuid NOT NULL,
  tax_category            smallint CHECK (tax_category BETWEEN 1 AND 7),
  useful_life_months      integer CHECK (useful_life_months BETWEEN 1 AND 1200),
  is_active               boolean NOT NULL DEFAULT true,
  created_at              timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (office_id, company_id, id),
  UNIQUE (company_id, name),
  CHECK (asset_account_id <> depreciation_account_id),
  CHECK (asset_account_id <> expense_account_id),
  CHECK (depreciation_account_id <> expense_account_id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, asset_account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, depreciation_account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (office_id, company_id, expense_account_id) REFERENCES app.account (office_id, company_id, id)
);

CREATE TABLE app.asset_setting (
  office_id                uuid NOT NULL,
  company_id               uuid NOT NULL,
  materiality_threshold    numeric(19, 2) CHECK (materiality_threshold > 0),
  tax_start                text CHECK (tax_start IN ('same_month', 'next_month')),
  disposal_account_id      uuid,
  PRIMARY KEY (company_id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, disposal_account_id) REFERENCES app.account (office_id, company_id, id)
);

ALTER TABLE app.asset_group   ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.asset_setting ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;

CREATE POLICY asset_group_select ON app.asset_group FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY asset_group_write ON app.asset_group FOR ALL TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_manage_chart()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_manage_chart()));

CREATE POLICY asset_setting_select ON app.asset_setting FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY asset_setting_write ON app.asset_setting FOR ALL TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_manage_chart()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_manage_chart()));

GRANT SELECT, INSERT, UPDATE ON app.asset_group, app.asset_setting TO app_user;

CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.asset_group
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.asset_setting
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TABLE app.asset_setting;
DROP TABLE app.asset_group;
