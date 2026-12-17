-- migrate:up

-- Year-end closing (docs/phase6-plan.md step 1), from the texts kept in docs/legal/
-- (verified 2026-12-17):
--   assets/ZKPO-lex-bg-2026-12-16.txt          ЗКПО, consolidated to ДВ бр. 110/2026
--   assets/ZID-ZKPO-DV110-2026-kik-info.txt    ЗИД на ЗКПО, ДВ бр. 110/2026 (§ 3, § 4, § 48)
--   accounting/ZSch-apis-2026.pdf              ЗСч, consolidated to ДВ бр. 115/2025
--   annual/NSI-GOD2025-NF2-*.pdf               НСИ, годишен отчет за дейността 2025
--
-- чл. 20: the corporate tax rate. чл. 70–71: a tax loss is carried forward for 5 years
-- and offset up to the whole positive result; from 01.01.2027 (§ 3, § 4) for 10 years and
-- up to 70 % of it. § 48, ал. 3: the result for 2026 still uses the old rules, so the
-- parameters change with the tax year 2027.
-- ЗСч, чл. 23 (изм. ДВ бр. 70/2024, from the euro date 01.01.2026): financial statements in
-- thousands of euro. The 2025 statements and the НСИ report for 2025 are in thousands of
-- leva (the form says "Сума - хил. лв."; the old text of чл. 23 is not in the file).

DO $$
DECLARE
  zkpo constant text := 'https://lex.bg/laws/ldoc/2135540562';
  dv110 constant text := 'https://kik-info.com/normativna-baza/darzhaven-vestnik/2026/110/';
  zsch constant text := 'https://www.ides.bg/media/2227/2026-zakon_za_schetovodstvoto-2.pdf';
  nsi constant text := 'https://www.nsi.bg/pages/godishen-otchet-za-deinostta-na-nefinansovite-predpriyatiya-sastavyashti-balans-prez-2025-godina-856';
  f constant text := '; docs/legal/assets/ZKPO-lex-bg-2026-12-16.txt';
  g constant text := '; docs/legal/assets/ZID-ZKPO-DV110-2026-kik-info.txt';
BEGIN
  PERFORM set_config('app.system_actor', 'migration:legal-year-end', true);
  INSERT INTO app.legal_parameter (key, value_numeric, value_json, valid_from, valid_to, source_url, source_ref, verified_at)
  VALUES
    ('corporate_tax_rate', 10, NULL, DATE '2007-01-01', NULL, zkpo,
     'ЗКПО, чл. 20: „Данъчната ставка на корпоративния данък е 10 на сто.“' || f, DATE '2026-12-17'),
    ('tax_loss_carry_years', 5, NULL, DATE '2007-01-01', DATE '2026-12-31', dv110,
     'ЗКПО, чл. 70, ал. 1 до ДВ бр. 110/2026: 5 години (§ 3, т. 1 заменя „5“ с „10“); за резултата за 2026 г. по досегашния ред (§ 48, ал. 3)' || g, DATE '2026-12-17'),
    ('tax_loss_carry_years', 10, NULL, DATE '2027-01-01', NULL, zkpo,
     'ЗКПО, чл. 70, ал. 1 (изм. ДВ бр. 110/2026, в сила от 01.01.2027 г.); непренесените загуби към 31.12.2026 г. също за 10 години от годината след формирането им (§ 48, ал. 1)' || f, DATE '2026-12-17'),
    ('tax_loss_offset_percent', 100, NULL, DATE '2007-01-01', DATE '2026-12-31', dv110,
     'ЗКПО, чл. 71, ал. 1 до ДВ бр. 110/2026: „до размера на“ положителния данъчен финансов резултат (§ 4 добавя „70 на сто от“)' || g, DATE '2026-12-17'),
    ('tax_loss_offset_percent', 70, NULL, DATE '2027-01-01', NULL, dv110,
     'ЗКПО, чл. 71, ал. 1 (изм. § 4 ЗИД ДВ бр. 110/2026, в сила от 01.01.2027 г.): до 70 на сто от положителния данъчен финансов резултат' || g, DATE '2026-12-17'),
    ('financial_statements_unit', NULL, '{"factor": 1000, "currency": "BGN"}', DATE '2016-01-01', DATE '2025-12-31', nsi,
     'Годишен отчет за дейността 2025 на НСИ, справки „Счетоводен баланс“ и „Отчет за приходите и разходите“: „Сума - хил. лв.“; docs/legal/annual/NSI-GOD2025-NF2-4-balans.pdf', DATE '2026-12-17'),
    ('financial_statements_unit', NULL, '{"factor": 1000, "currency": "EUR"}', DATE '2026-01-01', NULL, zsch,
     'ЗСч, чл. 23 (изм. ДВ бр. 70/2024, в сила от датата на приемане на еврото): „в хиляди евро“; docs/legal/accounting/ZSch-apis-2026.pdf', DATE '2026-12-17');
END
$$;

-- migrate:down

DO $$
BEGIN
  PERFORM set_config('app.system_actor', 'migration:legal-year-end', true);
  DELETE FROM app.legal_parameter
   WHERE key IN ('corporate_tax_rate', 'tax_loss_carry_years', 'tax_loss_offset_percent', 'financial_statements_unit');
END
$$;
