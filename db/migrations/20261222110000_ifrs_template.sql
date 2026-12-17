-- migrate:up
-- ============================================================================
-- ГФО по МСФО (docs/phase6-plan.md step 6, ADR-0041).
--   * МСС 1 (Регламент (ЕС) 2023/1803), минималните статии: параграфи 54, 56, 60 (текущи и
--     нетекущи), 82 и 102 (разходите по същност). docs/legal/accounting/IAS01-eurlex-2023-1803-excerpt.txt.
--   * valid_to_year: МСФО 18 (Регламент (ЕС) 2026/338, т. В1 и В8) заменя МСС 1 за годините от
--     01.01.2027 г., затова формата по МСС 1 важи до 2026 г. включително.
--   * review_note: формата по МСФО чака проверка от експерт (решение 1 а на плана).
-- ============================================================================
ALTER TABLE app.fs_template
  ADD COLUMN valid_to_year integer,
  ADD COLUMN review_note text,
  ADD CHECK (valid_to_year IS NULL OR valid_to_year >= form_year);

INSERT INTO app.fs_template (code, framework, statement, form_year, valid_to_year, name, source, checks, review_note) VALUES
  ('ias1-2025-balance', 'ifrs', 'balance', 2025, 2026, 'Отчет за финансовото състояние',
   'МСС 1, параграфи 54, 56 и 60 (Регламент (ЕС) 2023/1803; docs/legal/accounting/IAS01-eurlex-2023-1803-excerpt.txt)',
   '{"equal": [["A30", "L30"]]}',
   'Формата по МСС 1 чака проверка от експерт по МСФО. Съдържа минималните статии на параграф 54; другият всеобхватен доход не се извежда автоматично.'),
  ('ias1-2025-income', 'ifrs', 'income', 2025, 2026, 'Отчет за печалбата или загубата',
   'МСС 1, параграфи 82, 99 и 102, разходите по същност (Регламент (ЕС) 2023/1803)',
   '{"equal": [], "result": {"plus": ["P30"], "minus": []}}',
   'Формата по МСС 1 чака проверка от експерт по МСФО. Статията „Разходи за външни услуги“ е допълнителна (параграф 85).');

INSERT INTO app.fs_line (template_code, sort, code, label, label_small, label_micro, level, kind, side, into_codes, calc, forms) VALUES
  ('ias1-2025-balance', 10, 'H01', 'АКТИВИ', NULL, NULL, 0, 'heading', 'D', '{}', NULL, '{full}'),
  ('ias1-2025-balance', 20, 'H02', 'Нетекущи активи', NULL, NULL, 0, 'heading', 'D', '{}', NULL, '{full}'),
  ('ias1-2025-balance', 30, 'A01', 'Имоти, машини и съоръжения', NULL, NULL, 1, 'item', 'D', '{A10}', NULL, '{full}'),
  ('ias1-2025-balance', 40, 'A02', 'Инвестиционни имоти', NULL, NULL, 1, 'item', 'D', '{A10}', NULL, '{full}'),
  ('ias1-2025-balance', 50, 'A03', 'Нематериални активи', NULL, NULL, 1, 'item', 'D', '{A10}', NULL, '{full}'),
  ('ias1-2025-balance', 60, 'A04', 'Инвестиции, отчетени по метода на собствения капитал', NULL, NULL, 1, 'item', 'D', '{A10}', NULL, '{full}'),
  ('ias1-2025-balance', 70, 'A05', 'Финансови активи', NULL, NULL, 1, 'item', 'D', '{A10}', NULL, '{full}'),
  ('ias1-2025-balance', 80, 'A06', 'Биологични активи', NULL, NULL, 1, 'item', 'D', '{A10}', NULL, '{full}'),
  ('ias1-2025-balance', 90, 'A07', 'Търговски и други вземания', NULL, NULL, 1, 'item', 'D', '{A10}', NULL, '{full}'),
  ('ias1-2025-balance', 100, 'A08', 'Отсрочени данъчни активи', NULL, NULL, 1, 'item', 'D', '{A10}', NULL, '{full}'),
  ('ias1-2025-balance', 110, 'A10', 'Общо нетекущи активи', NULL, NULL, 0, 'total', 'D', '{A30}', NULL, '{full}'),
  ('ias1-2025-balance', 120, 'H03', 'Текущи активи', NULL, NULL, 0, 'heading', 'D', '{}', NULL, '{full}'),
  ('ias1-2025-balance', 130, 'A11', 'Материални запаси', NULL, NULL, 1, 'item', 'D', '{A20}', NULL, '{full}'),
  ('ias1-2025-balance', 140, 'A12', 'Биологични активи', NULL, NULL, 1, 'item', 'D', '{A20}', NULL, '{full}'),
  ('ias1-2025-balance', 150, 'A13', 'Търговски и други вземания', NULL, NULL, 1, 'item', 'D', '{A20}', NULL, '{full}'),
  ('ias1-2025-balance', 160, 'A14', 'Активи за текущи данъци', NULL, NULL, 1, 'item', 'D', '{A20}', NULL, '{full}'),
  ('ias1-2025-balance', 170, 'A15', 'Финансови активи', NULL, NULL, 1, 'item', 'D', '{A20}', NULL, '{full}'),
  ('ias1-2025-balance', 180, 'A16', 'Парични средства и парични еквиваленти', NULL, NULL, 1, 'item', 'D', '{A20}', NULL, '{full}'),
  ('ias1-2025-balance', 190, 'A17', 'Активи, класифицирани като държани за продажба', NULL, NULL, 1, 'item', 'D', '{A20}', NULL, '{full}'),
  ('ias1-2025-balance', 200, 'A20', 'Общо текущи активи', NULL, NULL, 0, 'total', 'D', '{A30}', NULL, '{full}'),
  ('ias1-2025-balance', 210, 'A30', 'Общо активи', NULL, NULL, 0, 'total', 'D', '{}', NULL, '{full}'),
  ('ias1-2025-balance', 220, 'H04', 'СОБСТВЕН КАПИТАЛ И ПАСИВИ', NULL, NULL, 0, 'heading', 'C', '{}', NULL, '{full}'),
  ('ias1-2025-balance', 230, 'H05', 'Собствен капитал', NULL, NULL, 0, 'heading', 'C', '{}', NULL, '{full}'),
  ('ias1-2025-balance', 240, 'E01', 'Емитиран капитал', NULL, NULL, 1, 'item', 'C', '{E10}', NULL, '{full}'),
  ('ias1-2025-balance', 250, 'E02', 'Резерви', NULL, NULL, 1, 'item', 'C', '{E10}', NULL, '{full}'),
  ('ias1-2025-balance', 260, 'E03', 'Натрупана печалба (загуба)', NULL, NULL, 1, 'total', 'C', '{E10}', NULL, '{full}'),
  ('ias1-2025-balance', 270, 'E04', 'от минали години', NULL, NULL, 2, 'item', 'C', '{E03}', NULL, '{full}'),
  ('ias1-2025-balance', 280, 'E05', 'за годината', NULL, NULL, 2, 'calc', 'C', '{E03}', '{"plus": ["P30"], "minus": []}'::jsonb, '{full}'),
  ('ias1-2025-balance', 290, 'E10', 'Общо собствен капитал', NULL, NULL, 0, 'total', 'C', '{L30}', NULL, '{full}'),
  ('ias1-2025-balance', 300, 'H06', 'Нетекущи пасиви', NULL, NULL, 0, 'heading', 'C', '{}', NULL, '{full}'),
  ('ias1-2025-balance', 310, 'L01', 'Финансови пасиви', NULL, NULL, 1, 'item', 'C', '{L10}', NULL, '{full}'),
  ('ias1-2025-balance', 320, 'L02', 'Търговски и други задължения', NULL, NULL, 1, 'item', 'C', '{L10}', NULL, '{full}'),
  ('ias1-2025-balance', 330, 'L03', 'Провизии', NULL, NULL, 1, 'item', 'C', '{L10}', NULL, '{full}'),
  ('ias1-2025-balance', 340, 'L04', 'Отсрочени данъчни пасиви', NULL, NULL, 1, 'item', 'C', '{L10}', NULL, '{full}'),
  ('ias1-2025-balance', 350, 'L10', 'Общо нетекущи пасиви', NULL, NULL, 0, 'total', 'C', '{L30}', NULL, '{full}'),
  ('ias1-2025-balance', 360, 'H07', 'Текущи пасиви', NULL, NULL, 0, 'heading', 'C', '{}', NULL, '{full}'),
  ('ias1-2025-balance', 370, 'L11', 'Търговски и други задължения', NULL, NULL, 1, 'item', 'C', '{L20}', NULL, '{full}'),
  ('ias1-2025-balance', 380, 'L12', 'Финансови пасиви', NULL, NULL, 1, 'item', 'C', '{L20}', NULL, '{full}'),
  ('ias1-2025-balance', 390, 'L13', 'Пасиви за текущи данъци', NULL, NULL, 1, 'item', 'C', '{L20}', NULL, '{full}'),
  ('ias1-2025-balance', 400, 'L14', 'Провизии', NULL, NULL, 1, 'item', 'C', '{L20}', NULL, '{full}'),
  ('ias1-2025-balance', 410, 'L15', 'Пасиви, включени в групи за освобождаване, държани за продажба', NULL, NULL, 1, 'item', 'C', '{L20}', NULL, '{full}'),
  ('ias1-2025-balance', 420, 'L20', 'Общо текущи пасиви', NULL, NULL, 0, 'total', 'C', '{L30}', NULL, '{full}'),
  ('ias1-2025-balance', 430, 'L30', 'Общо собствен капитал и пасиви', NULL, NULL, 0, 'total', 'C', '{}', NULL, '{full}'),
  ('ias1-2025-income', 10, 'R01', 'Приходи', NULL, NULL, 0, 'item', 'C', '{R10}', NULL, '{full}'),
  ('ias1-2025-income', 20, 'R02', 'в т. ч. приходи от лихви по метода на ефективния лихвен процент', NULL, NULL, 1, 'item', 'C', '{R01}', NULL, '{full}'),
  ('ias1-2025-income', 30, 'R03', 'Други доходи', NULL, NULL, 0, 'item', 'C', '{R10}', NULL, '{full}'),
  ('ias1-2025-income', 40, 'R10', 'Общо приходи и доходи', NULL, NULL, 0, 'total', 'C', '{}', NULL, '{full}'),
  ('ias1-2025-income', 50, 'X01', 'Промени в запасите от продукция и незавършено производство', NULL, NULL, 0, 'item', 'D', '{X10}', NULL, '{full}'),
  ('ias1-2025-income', 60, 'X02', 'Използвани суровини, материали и консумативи', NULL, NULL, 0, 'item', 'D', '{X10}', NULL, '{full}'),
  ('ias1-2025-income', 70, 'X03', 'Разходи за външни услуги', NULL, NULL, 0, 'item', 'D', '{X10}', NULL, '{full}'),
  ('ias1-2025-income', 80, 'X04', 'Разходи за изплащане на доходи на наетите лица', NULL, NULL, 0, 'item', 'D', '{X10}', NULL, '{full}'),
  ('ias1-2025-income', 90, 'X05', 'Разходи за амортизация', NULL, NULL, 0, 'item', 'D', '{X10}', NULL, '{full}'),
  ('ias1-2025-income', 100, 'X06', 'Загуби от обезценка по МСФО 9 (нетно)', NULL, NULL, 0, 'item', 'D', '{X10}', NULL, '{full}'),
  ('ias1-2025-income', 110, 'X07', 'Други разходи', NULL, NULL, 0, 'item', 'D', '{X10}', NULL, '{full}'),
  ('ias1-2025-income', 120, 'X10', 'Общо разходи', NULL, NULL, 0, 'total', 'D', '{}', NULL, '{full}'),
  ('ias1-2025-income', 130, 'F01', 'Финансови приходи', NULL, NULL, 0, 'item', 'C', '{}', NULL, '{full}'),
  ('ias1-2025-income', 140, 'F02', 'Разходи за финансиране', NULL, NULL, 0, 'item', 'D', '{}', NULL, '{full}'),
  ('ias1-2025-income', 150, 'F03', 'Дял от печалбата (загубата) на асоциирани и съвместни предприятия', NULL, NULL, 0, 'item', 'C', '{}', NULL, '{full}'),
  ('ias1-2025-income', 160, 'P10', 'Печалба (загуба) преди данъчно облагане', NULL, NULL, 0, 'calc', 'C', '{}', '{"plus": ["R10", "F01", "F03"], "minus": ["X10", "F02"]}'::jsonb, '{full}'),
  ('ias1-2025-income', 170, 'P20', 'Разходи за данъци', NULL, NULL, 0, 'item', 'D', '{}', NULL, '{full}'),
  ('ias1-2025-income', 180, 'P30', 'Печалба (загуба) за периода', NULL, NULL, 0, 'calc', 'C', '{}', '{"plus": ["P10"], "minus": ["P20"]}'::jsonb, '{full}');

-- migrate:down
DELETE FROM app.fs_mapping WHERE template_code IN ('ias1-2025-balance', 'ias1-2025-income');
DELETE FROM app.fs_line WHERE template_code IN ('ias1-2025-balance', 'ias1-2025-income');
DELETE FROM app.fs_template WHERE code IN ('ias1-2025-balance', 'ias1-2025-income');
ALTER TABLE app.fs_template DROP COLUMN review_note, DROP COLUMN valid_to_year;
