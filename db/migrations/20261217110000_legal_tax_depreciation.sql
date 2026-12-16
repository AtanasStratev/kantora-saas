-- migrate:up

-- Tax depreciation under ЗКПО (docs/phase5-plan.md step 1), from the texts kept in
-- docs/legal/assets/ (verified 2026-12-16):
--   ZKPO-lex-bg-2026-12-16.txt  lex.bg, consolidated to ДВ бр. 110 of 08.12.2026
--   ZID-ZKPO-DV30-2026-kik-info.txt, ZID-ZKPO-DV110-2026-kik-info.txt  the 2026 amending acts
--
-- чл. 55, ал. 2: maximum annual norms per category, in percent. The table carries no
-- amendment mark since the law came into force on 01.01.2007 (only the description of
-- category IV was extended by ДВ бр. 110/2007 from 01.01.2008).
-- Category VI is "100 / years of the legal limitation", at most 33 1/3: kept as a fraction
-- so that no rounded number is stored.
-- чл. 55, ал. 3: category II up to 50 % for a new, unused asset of an initial investment.
-- чл. 55, ал. 7 (нова ДВ бр. 104/2020, от 01.01.2021): category IV up to 100 % for
--   software, and computers/phones with software, on the list of чл. 118, ал. 16 ЗДДС.
-- чл. 55, ал. 8 (нова ДВ бр. 30/2026, от 01.01.2026) with § 16 ПЗР: category V up to 50 %
--   for electric cars ACQUIRED on or after 01.01.2026 (valid_from is an acquisition date).
-- чл. 50, ал. 1, т. 2 and чл. 51, ал. 1, т. 1, г), бб): the tax asset threshold is the
--   lower of the company's own materiality threshold and "седемстотин лева" (изм. ДВ бр.
--   110/2007, от 01.01.2008); "хиляда евро" by ДВ бр. 110/2026, § 1–2, applied by § 50 ПЗР
--   to assets ACQUIRED on or after 01.01.2027. The lev amount for assets acquired in 2026
--   is a euro amount by ЗВЕРБ чл. 11, ал. 2: the conversion is in rounding.ts.
-- § 49 ПЗР ДВ бр. 110/2026: for 2027–2029, new assets for AI systems or high-performance
--   computing, acquired on or after 01.01.2027: up to twice the category norm, at most 100 %.
DO $$
DECLARE
  zkpo constant text := 'https://lex.bg/laws/ldoc/2135540562';
  dv110 constant text := 'https://kik-info.com/normativna-baza/darzhaven-vestnik/2026/110/';
  dv30 constant text := 'https://kik-info.com/normativna-baza/darzhaven-vestnik/2026/30/';
  f constant text := '; docs/legal/assets/ZKPO-lex-bg-2026-12-16.txt';
BEGIN
  PERFORM set_config('app.system_actor', 'migration:legal-tax-depreciation', true);
  INSERT INTO app.legal_parameter (key, value_numeric, value_json, valid_from, valid_to, source_url, source_ref, verified_at)
  VALUES
    ('tax_depreciation_norm_cat1', 4, NULL, DATE '2007-01-01', NULL, zkpo, 'ЗКПО, чл. 55, ал. 1, т. 1 и ал. 2, категория I' || f, DATE '2026-12-16'),
    ('tax_depreciation_norm_cat2', 30, NULL, DATE '2007-01-01', NULL, zkpo, 'ЗКПО, чл. 55, ал. 1, т. 2 и ал. 2, категория II' || f, DATE '2026-12-16'),
    ('tax_depreciation_norm_cat3', 10, NULL, DATE '2007-01-01', NULL, zkpo, 'ЗКПО, чл. 55, ал. 1, т. 3 и ал. 2, категория III' || f, DATE '2026-12-16'),
    ('tax_depreciation_norm_cat4', 50, NULL, DATE '2007-01-01', NULL, zkpo, 'ЗКПО, чл. 55, ал. 1, т. 4 и ал. 2, категория IV' || f, DATE '2026-12-16'),
    ('tax_depreciation_norm_cat5', 25, NULL, DATE '2007-01-01', NULL, zkpo, 'ЗКПО, чл. 55, ал. 1, т. 5 и ал. 2, категория V' || f, DATE '2026-12-16'),
    ('tax_depreciation_norm_cat6_max', NULL, '{"numerator": 100, "denominator": 3}', DATE '2007-01-01', NULL, zkpo,
     'ЗКПО, чл. 55, ал. 1, т. 6 и ал. 2, категория VI: 100/години на правното ограничение, не повече от 33 1/3' || f, DATE '2026-12-16'),
    ('tax_depreciation_norm_cat7', 15, NULL, DATE '2007-01-01', NULL, zkpo, 'ЗКПО, чл. 55, ал. 1, т. 7 и ал. 2, категория VII' || f, DATE '2026-12-16'),
    ('tax_depreciation_norm_cat2_initial_investment', 50, NULL, DATE '2007-01-01', NULL, zkpo,
     'ЗКПО, чл. 55, ал. 3: категория II, първоначална инвестиция, фабрично нови активи' || f, DATE '2026-12-16'),
    ('tax_depreciation_norm_cat4_listed_software', 100, NULL, DATE '2021-01-01', NULL, zkpo,
     'ЗКПО, чл. 55, ал. 7 (нова ДВ бр. 104 от 2020 г., в сила от 01.01.2021 г.): софтуер и техника по списъка на чл. 118, ал. 16 ЗДДС' || f, DATE '2026-12-16'),
    ('tax_depreciation_norm_cat5_electric', 50, NULL, DATE '2026-01-01', NULL, dv30,
     'ЗКПО, чл. 55, ал. 8 (нова ДВ бр. 30 от 2026 г., в сила от 01.01.2026 г.); § 16 ПЗР: за електрически автомобили, придобити на или след 01.01.2026 г. (датата е на придобиване)' || f, DATE '2026-12-16'),
    ('tax_asset_threshold_bgn', 700, NULL, DATE '2008-01-01', DATE '2026-12-31', zkpo,
     'ЗКПО, чл. 50, ал. 1, т. 2 и чл. 51, ал. 1, т. 1, буква „г“, подбуква „бб“ (изм. ДВ бр. 110 от 2007 г., в сила от 01.01.2008 г.): „седемстотин лева“, за активи, придобити до 31.12.2026 г. (§ 50 ПЗР ДВ бр. 110 от 2026 г.); от 01.01.2026 г. в евро по ЗВЕРБ, чл. 11, ал. 2; docs/legal/assets/ZID-ZKPO-DV110-2026-kik-info.txt', DATE '2026-12-16'),
    ('tax_asset_threshold_eur', 1000, NULL, DATE '2027-01-01', NULL, dv110,
     'ЗКПО, чл. 50, ал. 1, т. 2 и чл. 51, ал. 1, т. 1, буква „г“, подбуква „бб“ (изм. ДВ бр. 110 от 2026 г., § 1 и 2, в сила от 01.01.2027 г.): „хиляда евро“, за активи, придобити на или след 01.01.2027 г. (§ 50 ПЗР)' || f, DATE '2026-12-16'),
    ('tax_depreciation_ai_assets', NULL, '{"multiplier": 2, "max_percent": 100}', DATE '2027-01-01', DATE '2029-12-31', dv110,
     '§ 49 ПЗР на ЗИД на ЗКПО (ДВ бр. 110 от 2026 г.): активи за системи с изкуствен интелект и високопроизводителна техника, нови, придобити на или след 01.01.2027 г.; до двойната норма на категорията, не повече от 100 %; за 2027–2029 г.; docs/legal/assets/ZID-ZKPO-DV110-2026-kik-info.txt', DATE '2026-12-16');
END
$$;

-- migrate:down

DO $$
BEGIN
  PERFORM set_config('app.system_actor', 'migration:legal-tax-depreciation', true);
  DELETE FROM app.legal_parameter WHERE key LIKE 'tax_depreciation_%' OR key LIKE 'tax_asset_threshold_%';
END
$$;
