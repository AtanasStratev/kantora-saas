-- migrate:up

-- The fixed tax reliefs for 2026 (ADR-0051), from the texts in docs/legal/payroll/:
--   ZDBRB-2026-DV69-kik-info.txt       ЗДБРБ за 2026 г., ДВ бр. 69/31.07.2026, ПЗР § 3
--   ZDDFL-izm-DV110-2026-kik-info.txt  ЗИД на ЗДДФЛ, ДВ бр. 110/08.12.2026 (в сила от 01.01.2027)
--   euro/ZVERB-justice-bg.pdf          ЗВЕРБ, чл. 11, ал. 2, чл. 12 и 13
-- чл. 22в and 22г: § 3, ал. 1 and 2 of the budget law set the 2026 amounts in euro.
-- чл. 18, ал. 1: until 31.12.2026 the text reads „със 7920 лв.“ (ДВ бр. 110/2026, § 1, т. 1
-- replaces exactly these words from 2027). Amounts in leva in existing legal instruments are
-- amounts in euro at the official rate (ЗВЕРБ, чл. 11, ал. 2): 7920 / 1,95583 = 4049,4316…
-- → 4049,43 (чл. 12–13). Only 2026: later years come with their own texts.
DO $$
DECLARE
  zdbrb constant text := 'https://kik-info.com/normativna-baza/darzhaven-vestnik/2026/69/';
  zid constant text := 'https://kik-info.com/normativna-baza/darzhaven-vestnik/2026/110/';
  v constant date := DATE '2026-12-24';
BEGIN
  PERFORM set_config('app.system_actor', 'migration:legal-tax-reliefs-2026', true);
  INSERT INTO app.legal_parameter (key, value_numeric, value_json, valid_from, valid_to, source_url, source_ref, verified_at)
  VALUES
    ('tax_relief_children_annual', NULL, '{"one": "3067.75", "two": "6135.50", "three": "9203.25"}'::jsonb,
     DATE '2026-01-01', DATE '2026-12-31', zdbrb,
     'ЗДБРБ за 2026 г., ПЗР § 3, ал. 1: облекчение по чл. 22в ЗДДФЛ за 2026 г. — 3 067,75 евро за едно, 6 135,50 евро за две, 9 203,25 евро за три и повече ненавършили пълнолетие деца; docs/legal/payroll/ZDBRB-2026-DV69-kik-info.txt', v),
    ('tax_relief_disabled_child_annual', 6135.50, NULL, DATE '2026-01-01', DATE '2026-12-31', zdbrb,
     'ЗДБРБ за 2026 г., ПЗР § 3, ал. 2: облекчение по чл. 22г ЗДДФЛ за 2026 г. — 6 135,50 евро; docs/legal/payroll/ZDBRB-2026-DV69-kik-info.txt', v),
    ('tax_relief_disability_annual', 4049.43, NULL, DATE '2026-01-01', DATE '2026-12-31', zid,
     'ЗДДФЛ, чл. 18, ал. 1 в редакцията до 31.12.2026: „със 7920 лв.“ (заменени от 01.01.2027 с ДВ бр. 110/2026, § 1, т. 1); превалутиране по ЗВЕРБ, чл. 11, ал. 2, чл. 12–13: 7920 / 1,95583 = 4049,43 евро; docs/legal/payroll/ZDDFL-izm-DV110-2026-kik-info.txt', v);
END $$;

-- migrate:down

DO $$
BEGIN
  PERFORM set_config('app.system_actor', 'migration:legal-tax-reliefs-2026', true);
  DELETE FROM app.legal_parameter
   WHERE key IN ('tax_relief_children_annual', 'tax_relief_disabled_child_annual', 'tax_relief_disability_annual')
     AND valid_from = DATE '2026-01-01';
END $$;
