-- migrate:up

-- Limits on cash payments (docs/phase4-plan.md step 1), from the text of the Закон за
-- ограничаване на плащанията в брой kept in docs/legal/cash/ZOPB-lex-bg-2026-12-10.txt
-- (lex.bg, consolidated to ДВ бр. 72 of 27.08.2024; verified 2026-12-10):
--   чл. 3, ал. 1, т. 1 (изм. ДВ бр. 95/2015, в сила от 01.01.2016): payments "на стойност,
--     равна на или надвишаваща 10 000 лв." only by transfer or deposit to a payment
--     account; т. 2: also linked payments on the same ground with that total
--   чл. 3, ал. 1, т. 4 (нова ДВ бр. 66/2023, в сила от 01.09.2023): dividends "на стойност,
--     равна на или надвишаваща 1000 лв."
-- The values are in LEVA, as in the text. From 01.01.2026 they are deemed euro amounts
-- by ЗВЕРБ чл. 11, ал. 2 (conversion by чл. 12, rounding by чл. 13): the conversion is
-- done in packages/domain/rounding.ts, never stored as a separate number.
DO $$
BEGIN
  PERFORM set_config('app.system_actor', 'migration:legal-cash-limit', true);
  INSERT INTO app.legal_parameter (key, value_numeric, valid_from, valid_to, source_url, source_ref, verified_at)
  VALUES
    ('cash_payment_limit_bgn', 10000, DATE '2016-01-01', NULL,
     'https://lex.bg/bg/laws/ldoc/2135718725',
     'Закон за ограничаване на плащанията в брой, чл. 3, ал. 1, т. 1 и 2 (изм. ДВ бр. 95 от 2015 г., в сила от 01.01.2016 г.); от 01.01.2026 г. в евро по ЗВЕРБ, чл. 11, ал. 2; docs/legal/cash/ZOPB-lex-bg-2026-12-10.txt',
     DATE '2026-12-10'),
    ('cash_payment_limit_dividend_bgn', 1000, DATE '2023-09-01', NULL,
     'https://lex.bg/bg/laws/ldoc/2135718725',
     'Закон за ограничаване на плащанията в брой, чл. 3, ал. 1, т. 4 (нова ДВ бр. 66 от 2023 г., в сила от 01.09.2023 г.); от 01.01.2026 г. в евро по ЗВЕРБ, чл. 11, ал. 2; docs/legal/cash/ZOPB-lex-bg-2026-12-10.txt',
     DATE '2026-12-10');
END
$$;

-- migrate:down

DO $$
BEGIN
  PERFORM set_config('app.system_actor', 'migration:legal-cash-limit', true);
  DELETE FROM app.legal_parameter WHERE key IN ('cash_payment_limit_bgn', 'cash_payment_limit_dividend_bgn');
END
$$;
