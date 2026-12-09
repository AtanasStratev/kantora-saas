-- migrate:up

-- ============================================================================
-- VIES-декларация (ППЗДДС чл. 117, приложение № 15; ADR-0021): the data of the sections
-- "Декларатор" (VDR) and "Регистрирано лице" (VTR) that do not change every month, kept
-- with the company's VAT settings. The ЕГН/ЛНЧ of the person submitting is NOT stored:
-- it is typed at each export and goes only into the downloaded file (owner's decision,
-- 2026-12-10). Lengths are those of the fields in приложение № 15.
-- ============================================================================
ALTER TABLE app.vat_setting
  ADD COLUMN correspondence_address text CHECK (length(correspondence_address) <= 200),
  ADD COLUMN declarant_name     text CHECK (length(declarant_name) <= 150),
  ADD COLUMN declarant_city     text CHECK (length(declarant_city) <= 50),
  ADD COLUMN declarant_postcode text CHECK (declarant_postcode ~ '^[0-9]{4}$'),
  ADD COLUMN declarant_address  text CHECK (length(declarant_address) <= 150),
  ADD COLUMN declarant_capacity text CHECK (declarant_capacity IN ('A', 'R'));

-- migrate:down

ALTER TABLE app.vat_setting
  DROP COLUMN correspondence_address,
  DROP COLUMN declarant_name,
  DROP COLUMN declarant_city,
  DROP COLUMN declarant_postcode,
  DROP COLUMN declarant_address,
  DROP COLUMN declarant_capacity;
