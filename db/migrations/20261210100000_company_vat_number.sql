-- migrate:up

-- ============================================================================
-- The company's VAT number goes in every record of DEKLAR.TXT, PRODAGBI.TXT and
-- POKUPKI.TXT (ППЗДДС приложение № 12, fields 00-01, 02-00, 03-02; ADR-0020). Same format
-- check as the counterparty's VAT number (migration 20261124100000): country code + 2–13
-- characters, at most 15, the length of the field.
-- ============================================================================
SELECT set_config('app.system_actor', 'migration:company-vat-number', true);
UPDATE app.company SET vat_number = NULL WHERE vat_number IS NOT NULL AND trim(vat_number) = '';
ALTER TABLE app.company
  ADD CONSTRAINT company_vat_number_format CHECK (vat_number ~ '^[A-Z]{2}[0-9A-Z]{2,13}$');

-- migrate:down

ALTER TABLE app.company DROP CONSTRAINT company_vat_number_format;
