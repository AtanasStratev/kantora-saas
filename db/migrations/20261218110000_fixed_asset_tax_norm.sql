-- migrate:up

-- The tax norm of an asset (docs/phase5-plan.md step 4, ADR-0032).
--   * tax_basis: which maximum of ЗКПО чл. 55 applies: the category's (ал. 2), a new
--     initial investment in category II (ал. 3), software on the list of чл. 118, ал. 16
--     ЗДДС in category IV (ал. 7), an electric car in category V (ал. 8).
--   * tax_rate: the annual norm the company chose (чл. 58, ал. 3 ГДАН), in percent with up
--     to 4 decimals; NULL means the maximum. Category VI has no fixed maximum (100 / years
--     of the legal limit), so it needs an explicit norm.
-- The maximum itself is a legal parameter, checked in packages/db/src/fixed-assets.ts.
ALTER TABLE app.fixed_asset
  ADD COLUMN tax_basis text NOT NULL DEFAULT 'standard'
    CHECK (tax_basis IN ('standard', 'initial_investment', 'listed_software', 'electric_car')),
  ADD COLUMN tax_rate numeric(7, 4) CHECK (tax_rate > 0 AND tax_rate <= 100),
  ADD CONSTRAINT fixed_asset_tax_basis_category CHECK (
    tax_basis = 'standard'
    OR (tax_basis = 'initial_investment' AND tax_category = 2)
    OR (tax_basis = 'listed_software' AND tax_category = 4)
    OR (tax_basis = 'electric_car' AND tax_category = 5)
  ),
  ADD CONSTRAINT fixed_asset_tax_rate_needs_category CHECK (tax_rate IS NULL OR tax_category IS NOT NULL),
  ADD CONSTRAINT fixed_asset_cat6_rate CHECK (tax_category IS DISTINCT FROM 6 OR tax_rate IS NOT NULL);

-- migrate:down

ALTER TABLE app.fixed_asset
  DROP CONSTRAINT fixed_asset_cat6_rate,
  DROP CONSTRAINT fixed_asset_tax_rate_needs_category,
  DROP CONSTRAINT fixed_asset_tax_basis_category,
  DROP COLUMN tax_rate,
  DROP COLUMN tax_basis;
