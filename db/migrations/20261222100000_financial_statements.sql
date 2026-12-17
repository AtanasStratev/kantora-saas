-- migrate:up
-- ============================================================================
-- ГФО по НСС и данни за ГОД на НСИ (docs/phase6-plan.md steps 5 and 7, ADR-0040).
--   * fs_template / fs_line: the forms are data, not code. The lines are the rows of the
--     НСИ annual report for 2025 (ГОД, справка 4 „Счетоводен баланс“ and справка 5 „Отчет
--     за приходите и разходите“, docs/legal/annual/) with their row codes. A new form is a
--     new template; the engine does not change.
--       - kind: heading (no amount), item (accounts are mapped to it), total (sum of the
--         lines that roll into it), calc (plus/minus other lines, optionally clamped).
--       - into_codes: the lines this line is added to. "в т. ч." rows roll into their
--         parent, so an account mapped to "над 1 година" also counts in the article.
--       - forms: in which form the line is shown: full, small (СС 1, т. 16.25 and 20.5)
--         and micro (СС 1, т. 16.24 and 20.4). label_small / label_micro: the name there.
--     Global reference data: readable by every user, written only by migrations.
--   * fs_mapping: account → line per company and template. reverse_line_code: where a
--     position (account + counterparty) with the opposite balance goes (a customer with a
--     credit balance → received advances). No account numbers in the code.
--   * company.size_category: ЗСч чл. 19 category, chosen by the accountant (the thresholds
--     in euro are not yet in docs/legal, so the program does not suggest it).
-- ============================================================================
CREATE TABLE app.fs_template (
  code       text PRIMARY KEY,
  framework  app.reporting_framework NOT NULL,
  statement  text NOT NULL CHECK (statement IN ('balance', 'income')),
  form_year  integer NOT NULL,
  name       text NOT NULL,
  source     text NOT NULL,
  -- equal: pairs of lines that must be equal (assets = liabilities); result: the profit
  -- (plus) and loss (minus) lines of the income statement.
  checks     jsonb NOT NULL DEFAULT '{}',
  UNIQUE (framework, statement, form_year)
);

CREATE TABLE app.fs_line (
  template_code text NOT NULL REFERENCES app.fs_template (code),
  sort          integer NOT NULL,
  code          text NOT NULL,
  label         text NOT NULL,
  label_small   text,
  label_micro   text,
  level         smallint NOT NULL CHECK (level BETWEEN 0 AND 5),
  kind          text NOT NULL CHECK (kind IN ('heading', 'item', 'total', 'calc')),
  side          char(1) NOT NULL CHECK (side IN ('D', 'C')),
  into_codes    text[] NOT NULL DEFAULT '{}',
  calc          jsonb,
  forms         text[] NOT NULL CHECK (forms <@ ARRAY['full', 'small', 'micro'] AND cardinality(forms) > 0),
  PRIMARY KEY (template_code, code),
  UNIQUE (template_code, sort),
  CHECK ((kind = 'calc') = (calc IS NOT NULL))
);

ALTER TABLE app.fs_template ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
ALTER TABLE app.fs_line ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY fs_template_select ON app.fs_template FOR SELECT TO app_user USING (true);
CREATE POLICY fs_line_select ON app.fs_line FOR SELECT TO app_user USING (true);
GRANT SELECT ON app.fs_template, app.fs_line TO app_user;

INSERT INTO app.fs_template (code, framework, statement, form_year, name, source, checks) VALUES
  ('nsi-2025-balance', 'nas', 'balance', 2025, 'Счетоводен баланс',
   'НСИ, годишен отчет за дейността 2025, справка 4 (docs/legal/annual/NSI-GOD2025-NF2-4-balans.pdf); съкратени форми: СС 1, т. 16.24 и 16.25',
   '{"equal": [["04500", "08500"]]}'),
  ('nsi-2025-income', 'nas', 'income', 2025, 'Отчет за приходите и разходите',
   'НСИ, годишен отчет за дейността 2025, справка 5 (docs/legal/annual/NSI-GOD2025-NF2-5-opr.pdf); съкратени форми: СС 1, т. 20.4 и 20.5',
   '{"equal": [["14500", "19500"]], "result": {"plus": ["14400"], "minus": ["19200"]}}');

INSERT INTO app.fs_line (template_code, sort, code, label, label_small, label_micro, level, kind, side, into_codes, calc, forms) VALUES
  ('nsi-2025-balance', 10, 'H01', 'АКТИВ', NULL, NULL, 0, 'heading', 'D', '{}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 20, '01000', 'А. Записан, но невнесен капитал', NULL, NULL, 0, 'item', 'D', '{04500}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 30, 'H02', 'Б. Нетекущи (дълготрайни) активи', NULL, NULL, 0, 'heading', 'D', '{}', NULL, '{full,small}'),
  ('nsi-2025-balance', 40, 'H03', 'I. Нематериални активи', NULL, NULL, 1, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 50, '02110', 'Продукти от развойна дейност', NULL, NULL, 2, 'item', 'D', '{02100}', NULL, '{full}'),
  ('nsi-2025-balance', 60, '02120', 'Концесии, патенти, лицензии, търговски марки, програмни продукти и други подобни права и активи', NULL, NULL, 2, 'item', 'D', '{02100}', NULL, '{full}'),
  ('nsi-2025-balance', 70, '02130', 'Търговска репутация', NULL, NULL, 2, 'item', 'D', '{02100}', NULL, '{full}'),
  ('nsi-2025-balance', 80, '02140', 'Предоставени аванси и нематериални активи в процес на изграждане', NULL, NULL, 2, 'item', 'D', '{02100}', NULL, '{full}'),
  ('nsi-2025-balance', 90, '02141', 'в т. ч. предоставени аванси', NULL, NULL, 3, 'item', 'D', '{02140}', NULL, '{full}'),
  ('nsi-2025-balance', 100, '02150', 'Активи с право на ползване по оперативен лизинг (само за предприятията, прилагащи МСС)', NULL, NULL, 2, 'item', 'D', '{02100}', NULL, '{full}'),
  ('nsi-2025-balance', 110, '02100', 'Общо за група I', 'I. Нематериални активи', NULL, 1, 'total', 'D', '{02000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 120, 'H04', 'II. Дълготрайни материални активи', NULL, NULL, 1, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 130, '02210', 'Земи и сгради', NULL, NULL, 2, 'total', 'D', '{02200}', NULL, '{full}'),
  ('nsi-2025-balance', 140, '02211', 'Земи', NULL, NULL, 3, 'item', 'D', '{02210}', NULL, '{full}'),
  ('nsi-2025-balance', 150, '02212', 'Сгради', NULL, NULL, 3, 'item', 'D', '{02210}', NULL, '{full}'),
  ('nsi-2025-balance', 160, '02220', 'Машини, производствено оборудване и апаратура', NULL, NULL, 2, 'item', 'D', '{02200}', NULL, '{full}'),
  ('nsi-2025-balance', 170, '02230', 'Съоръжения и други', NULL, NULL, 2, 'item', 'D', '{02200}', NULL, '{full}'),
  ('nsi-2025-balance', 180, '02240', 'Предоставени аванси и дълготрайни материални активи в процес на изграждане', NULL, NULL, 2, 'item', 'D', '{02200}', NULL, '{full}'),
  ('nsi-2025-balance', 190, '02241', 'в т. ч. предоставени аванси', NULL, NULL, 3, 'item', 'D', '{02240}', NULL, '{full}'),
  ('nsi-2025-balance', 200, '02250', 'Активи с право на ползване по оперативен лизинг (само за предприятията, прилагащи МСС)', NULL, NULL, 2, 'item', 'D', '{02200}', NULL, '{full}'),
  ('nsi-2025-balance', 210, '02200', 'Общо за група II', 'II. Дълготрайни материални активи', NULL, 1, 'total', 'D', '{02000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 220, 'H05', 'III. Дългосрочни финансови активи', NULL, NULL, 1, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 230, '02310', 'Акции и дялове в предприятия от група', NULL, NULL, 2, 'item', 'D', '{02300}', NULL, '{full}'),
  ('nsi-2025-balance', 240, '02311', 'в т. ч. в нефинансови предприятия, вкл. централни управления', NULL, NULL, 3, 'item', 'D', '{02310}', NULL, '{full}'),
  ('nsi-2025-balance', 250, '02320', 'Предоставени заеми на предприятия от група', NULL, NULL, 2, 'item', 'D', '{02300}', NULL, '{full}'),
  ('nsi-2025-balance', 260, '02330', 'Акции и дялове в асоциирани и смесени предприятия', NULL, NULL, 2, 'item', 'D', '{02300}', NULL, '{full}'),
  ('nsi-2025-balance', 270, '02331', 'в т. ч. в нефинансови предприятия, вкл. централни управления', NULL, NULL, 3, 'item', 'D', '{02330}', NULL, '{full}'),
  ('nsi-2025-balance', 280, '02340', 'Предоставени заеми, свързани с асоциирани и смесени предприятия', NULL, NULL, 2, 'item', 'D', '{02300}', NULL, '{full}'),
  ('nsi-2025-balance', 290, '02350', 'Дългосрочни инвестиции', NULL, NULL, 2, 'item', 'D', '{02300}', NULL, '{full}'),
  ('nsi-2025-balance', 300, 'H06', 'в това число:', NULL, NULL, 3, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 310, '02351', 'Дългови ценни книжа (облигации)', NULL, NULL, 3, 'item', 'D', '{02350}', NULL, '{full}'),
  ('nsi-2025-balance', 320, '02352', 'Капиталови ценни книжа (акции и дялове)', NULL, NULL, 3, 'item', 'D', '{02350}', NULL, '{full}'),
  ('nsi-2025-balance', 330, '02353', 'Инвестиционни имоти', NULL, NULL, 3, 'item', 'D', '{02350}', NULL, '{full}'),
  ('nsi-2025-balance', 340, '02354', 'Активи (инвестиционни имоти) с право на ползване по оперативен лизинг (само за предприятията, прилагащи МСС)', NULL, NULL, 3, 'item', 'D', '{02350}', NULL, '{full}'),
  ('nsi-2025-balance', 350, '02360', 'Други заеми', NULL, NULL, 2, 'item', 'D', '{02300}', NULL, '{full}'),
  ('nsi-2025-balance', 360, '02370', 'Изкупени собствени акции', NULL, NULL, 2, 'item', 'D', '{02300}', NULL, '{full}'),
  ('nsi-2025-balance', 370, '02300', 'Общо за група III', 'III. Дългосрочни финансови активи', NULL, 1, 'total', 'D', '{02000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 380, '02400', 'IV. Отсрочени данъци', NULL, NULL, 1, 'item', 'D', '{02000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 390, '02000', 'Общо за раздел Б', NULL, 'Б. Нетекущи (дълготрайни) активи', 0, 'total', 'D', '{04500}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 400, 'H07', 'В. Текущи (краткотрайни) активи', NULL, NULL, 0, 'heading', 'D', '{}', NULL, '{full,small}'),
  ('nsi-2025-balance', 410, 'H08', 'I. Материални запаси', NULL, NULL, 1, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 420, '03110', 'Суровини и материали', NULL, NULL, 2, 'item', 'D', '{03100}', NULL, '{full}'),
  ('nsi-2025-balance', 430, '03120', 'Незавършено производство', NULL, NULL, 2, 'item', 'D', '{03100}', NULL, '{full}'),
  ('nsi-2025-balance', 440, '03121', 'в т. ч. млади животни и животни за угояване и разплод', NULL, NULL, 3, 'item', 'D', '{03120}', NULL, '{full}'),
  ('nsi-2025-balance', 450, '03130', 'Продукция и стоки', NULL, NULL, 2, 'total', 'D', '{03100}', NULL, '{full}'),
  ('nsi-2025-balance', 460, '03131', 'Продукция', NULL, NULL, 3, 'item', 'D', '{03130}', NULL, '{full}'),
  ('nsi-2025-balance', 470, '03132', 'Стоки', NULL, NULL, 3, 'item', 'D', '{03130}', NULL, '{full}'),
  ('nsi-2025-balance', 480, '03140', 'Предоставени аванси', NULL, NULL, 2, 'item', 'D', '{03100}', NULL, '{full}'),
  ('nsi-2025-balance', 490, '03100', 'Общо за група I', 'I. Материални запаси', NULL, 1, 'total', 'D', '{03000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 500, 'H09', 'II. Вземания', NULL, NULL, 1, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 510, '03210', 'Вземания от клиенти и доставчици', NULL, NULL, 2, 'item', 'D', '{03200}', NULL, '{full}'),
  ('nsi-2025-balance', 520, '03211', 'в т. ч. над 1 година', NULL, NULL, 3, 'item', 'D', '{03210}', NULL, '{full}'),
  ('nsi-2025-balance', 530, '03220', 'Вземания от предприятия от група', NULL, NULL, 2, 'item', 'D', '{03200}', NULL, '{full}'),
  ('nsi-2025-balance', 540, '03221', 'в т. ч. над 1 година', NULL, NULL, 3, 'item', 'D', '{03220}', NULL, '{full}'),
  ('nsi-2025-balance', 550, '03230', 'Вземания, свързани с асоциирани и смесени предприятия', NULL, NULL, 2, 'item', 'D', '{03200}', NULL, '{full}'),
  ('nsi-2025-balance', 560, '03231', 'в т. ч. над 1 година', NULL, NULL, 3, 'item', 'D', '{03230}', NULL, '{full}'),
  ('nsi-2025-balance', 570, '03240', 'Други вземания', NULL, NULL, 2, 'item', 'D', '{03200}', NULL, '{full}'),
  ('nsi-2025-balance', 580, '03241', 'в т. ч. над 1 година', NULL, NULL, 3, 'item', 'D', '{03240}', NULL, '{full}'),
  ('nsi-2025-balance', 590, '03200', 'Общо за група II', 'II. Вземания', NULL, 1, 'total', 'D', '{03000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 600, 'S0320', 'в т. ч. над 1 година', NULL, NULL, 2, 'calc', 'D', '{}', '{"plus": ["03211", "03221", "03231", "03241"], "minus": []}'::jsonb, '{small}'),
  ('nsi-2025-balance', 610, 'H10', 'III. Инвестиции', NULL, NULL, 1, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 620, '03310', 'Акции и дялове в предприятия от група', NULL, NULL, 2, 'item', 'D', '{03300}', NULL, '{full}'),
  ('nsi-2025-balance', 630, '03320', 'Изкупени собствени акции', NULL, NULL, 2, 'item', 'D', '{03300}', NULL, '{full}'),
  ('nsi-2025-balance', 640, '03330', 'Други инвестиции', NULL, NULL, 2, 'item', 'D', '{03300}', NULL, '{full}'),
  ('nsi-2025-balance', 650, 'H11', 'в това число:', NULL, NULL, 3, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 660, '03331', 'Дългови ценни книжа (облигации)', NULL, NULL, 3, 'item', 'D', '{03330}', NULL, '{full}'),
  ('nsi-2025-balance', 670, '03332', 'Капиталови ценни книжа (акции и дялове)', NULL, NULL, 3, 'item', 'D', '{03330}', NULL, '{full}'),
  ('nsi-2025-balance', 680, '03300', 'Общо за група III', 'III. Инвестиции', NULL, 1, 'total', 'D', '{03000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 690, 'H12', 'IV. Парични средства', NULL, NULL, 1, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 700, '03410', 'Касови наличности и сметки в страната', NULL, NULL, 2, 'total', 'D', '{03400}', NULL, '{full}'),
  ('nsi-2025-balance', 710, '03411', 'Касови наличности в лева', NULL, NULL, 3, 'item', 'D', '{03410}', NULL, '{full}'),
  ('nsi-2025-balance', 720, '03412', 'Касови наличности във валута (левова равностойност)', NULL, NULL, 3, 'item', 'D', '{03410}', NULL, '{full}'),
  ('nsi-2025-balance', 730, '03413', 'Разплащателни сметки', NULL, NULL, 3, 'item', 'D', '{03410}', NULL, '{full}'),
  ('nsi-2025-balance', 740, '03414', 'Блокирани парични средства', NULL, NULL, 3, 'item', 'D', '{03410}', NULL, '{full}'),
  ('nsi-2025-balance', 750, '03415', 'Парични еквиваленти', NULL, NULL, 3, 'item', 'D', '{03410}', NULL, '{full}'),
  ('nsi-2025-balance', 760, '03420', 'Касови наличности и сметки в чужбина', NULL, NULL, 2, 'total', 'D', '{03400}', NULL, '{full}'),
  ('nsi-2025-balance', 770, '03421', 'Касови наличности в лева', NULL, NULL, 3, 'item', 'D', '{03420}', NULL, '{full}'),
  ('nsi-2025-balance', 780, '03422', 'Касови наличности във валута', NULL, NULL, 3, 'item', 'D', '{03420}', NULL, '{full}'),
  ('nsi-2025-balance', 790, '03423', 'Разплащателни сметки във валута', NULL, NULL, 3, 'item', 'D', '{03420}', NULL, '{full}'),
  ('nsi-2025-balance', 800, '03424', 'Блокирани парични средства във валута', NULL, NULL, 3, 'item', 'D', '{03420}', NULL, '{full}'),
  ('nsi-2025-balance', 810, '03400', 'Общо за група IV', 'IV. Парични средства', NULL, 1, 'total', 'D', '{03000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 820, '03000', 'Общо за раздел В', NULL, 'В. Текущи (краткотрайни) активи', 0, 'total', 'D', '{04500}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 830, '04000', 'Г. Разходи за бъдещи периоди', NULL, NULL, 0, 'item', 'D', '{04500}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 840, '04500', 'Сума на актива (А+Б+В+Г)', NULL, NULL, 0, 'total', 'D', '{}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 850, 'H13', 'ПАСИВ', NULL, NULL, 0, 'heading', 'C', '{}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 860, 'H14', 'А. Собствен капитал', NULL, NULL, 0, 'heading', 'C', '{}', NULL, '{full,small}'),
  ('nsi-2025-balance', 870, '05100', 'I. Записан капитал', NULL, NULL, 1, 'total', 'C', '{05000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 880, '05110', 'Акционерен капитал', NULL, NULL, 2, 'total', 'C', '{05100}', NULL, '{full}'),
  ('nsi-2025-balance', 890, '05111', 'Котирани акции на финансовите пазари', NULL, NULL, 3, 'item', 'C', '{05110}', NULL, '{full}'),
  ('nsi-2025-balance', 900, '05112', 'Некотирани акции на финансовите пазари', NULL, NULL, 3, 'item', 'C', '{05110}', NULL, '{full}'),
  ('nsi-2025-balance', 910, '05120', 'Други видове записан капитал', NULL, NULL, 2, 'item', 'C', '{05100}', NULL, '{full}'),
  ('nsi-2025-balance', 920, '05121', 'в т. ч. допълнителен капитал (апортни вноски)', NULL, NULL, 3, 'item', 'C', '{05120}', NULL, '{full}'),
  ('nsi-2025-balance', 930, '05200', 'II. Премии от емисии', NULL, NULL, 1, 'item', 'C', '{05000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 940, '05300', 'III. Резерв от последващи оценки', NULL, NULL, 1, 'item', 'C', '{05000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 950, '05310', 'в т. ч. резерв от последващи оценки на финансови инструменти', NULL, NULL, 2, 'item', 'C', '{05300}', NULL, '{full}'),
  ('nsi-2025-balance', 960, 'H15', 'IV. Резерви', NULL, NULL, 1, 'heading', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 970, '05410', 'Законови резерви', NULL, NULL, 2, 'item', 'C', '{05400}', NULL, '{full}'),
  ('nsi-2025-balance', 980, '05420', 'Резерв, свързан с изкупени собствени акции', NULL, NULL, 2, 'item', 'C', '{05400}', NULL, '{full}'),
  ('nsi-2025-balance', 990, '05430', 'Резерв съгласно учредителен акт', NULL, NULL, 2, 'item', 'C', '{05400}', NULL, '{full}'),
  ('nsi-2025-balance', 1000, '05440', 'Други резерви', NULL, NULL, 2, 'item', 'C', '{05400}', NULL, '{full}'),
  ('nsi-2025-balance', 1010, '05441', 'в т. ч. допълнителни резерви', NULL, NULL, 3, 'item', 'C', '{05440}', NULL, '{full}'),
  ('nsi-2025-balance', 1020, '05400', 'Общо за група IV', 'IV. Резерви', NULL, 1, 'total', 'C', '{05000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 1030, 'H16', 'V. Натрупана печалба (загуба) от минали години', NULL, NULL, 1, 'heading', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 1040, '05510', 'Неразпределена печалба', NULL, NULL, 2, 'item', 'C', '{05500}', NULL, '{full}'),
  ('nsi-2025-balance', 1050, '05520', 'Непокрита загуба', NULL, NULL, 2, 'item', 'C', '{05500}', NULL, '{full}'),
  ('nsi-2025-balance', 1060, '05500', 'Общо за група V', 'V. Натрупана печалба (загуба) от минали години', NULL, 1, 'total', 'C', '{05000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 1070, 'H17', 'VI. Текуща печалба (загуба)', NULL, NULL, 1, 'heading', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 1080, '05600', 'Текуща печалба (загуба)', NULL, NULL, 2, 'calc', 'C', '{05700}', '{"plus": ["14400"], "minus": ["19200"]}'::jsonb, '{full}'),
  ('nsi-2025-balance', 1090, '05601', 'Авансово разпределена текуща печалба', NULL, NULL, 2, 'item', 'C', '{05700}', NULL, '{full}'),
  ('nsi-2025-balance', 1100, '05700', 'Общо за група VI', 'VI. Текуща печалба (загуба)', NULL, 1, 'total', 'C', '{05000}', NULL, '{full,small}'),
  ('nsi-2025-balance', 1110, '05000', 'Общо за раздел А', NULL, 'А. Собствен капитал', 0, 'total', 'C', '{08500}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 1120, 'H18', 'Б. Провизии и сходни задължения', NULL, NULL, 0, 'heading', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 1130, '06100', 'Провизии за пенсии и други подобни задължения', NULL, NULL, 1, 'item', 'C', '{06000}', NULL, '{full}'),
  ('nsi-2025-balance', 1140, '06200', 'Провизии за данъци', NULL, NULL, 1, 'item', 'C', '{06000}', NULL, '{full}'),
  ('nsi-2025-balance', 1150, '06210', 'в т. ч. отсрочени данъци', NULL, NULL, 2, 'item', 'C', '{06200}', NULL, '{full}'),
  ('nsi-2025-balance', 1160, '06300', 'Други провизии и сходни задължения', NULL, NULL, 1, 'item', 'C', '{06000}', NULL, '{full}'),
  ('nsi-2025-balance', 1170, '06000', 'Общо за раздел Б', 'Б. Провизии и сходни задължения', 'Б. Провизии и сходни задължения', 0, 'total', 'C', '{08500}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 1180, 'H19', 'В. Задължения', NULL, NULL, 0, 'heading', 'C', '{}', NULL, '{full,small}'),
  ('nsi-2025-balance', 1190, '07100', 'Облигационни заеми', NULL, NULL, 1, 'total', 'C', '{07000}', NULL, '{full}'),
  ('nsi-2025-balance', 1200, '07101', 'До 1 година', NULL, NULL, 2, 'item', 'C', '{07100,07001}', NULL, '{full}'),
  ('nsi-2025-balance', 1210, '07102', 'Над 1 година', NULL, NULL, 2, 'item', 'C', '{07100,07002}', NULL, '{full}'),
  ('nsi-2025-balance', 1220, 'H20', 'в това число:', NULL, NULL, 2, 'heading', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 1230, '07110', 'Конвертируеми облигационни заеми', NULL, NULL, 2, 'total', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 1240, '07111', 'До 1 година', NULL, NULL, 3, 'item', 'C', '{07110,07101}', NULL, '{full}'),
  ('nsi-2025-balance', 1250, '07112', 'Над 1 година', NULL, NULL, 3, 'item', 'C', '{07110,07102}', NULL, '{full}'),
  ('nsi-2025-balance', 1260, '07200', 'Задължения към финансови предприятия', NULL, NULL, 1, 'total', 'C', '{07000}', NULL, '{full}'),
  ('nsi-2025-balance', 1270, '07201', 'До 1 година', NULL, NULL, 2, 'item', 'C', '{07200,07001}', NULL, '{full}'),
  ('nsi-2025-balance', 1280, '07202', 'Над 1 година', NULL, NULL, 2, 'item', 'C', '{07200,07002}', NULL, '{full}'),
  ('nsi-2025-balance', 1290, '07300', 'Получени аванси', NULL, NULL, 1, 'total', 'C', '{07000}', NULL, '{full}'),
  ('nsi-2025-balance', 1300, '07301', 'До 1 година', NULL, NULL, 2, 'item', 'C', '{07300,07001}', NULL, '{full}'),
  ('nsi-2025-balance', 1310, '07302', 'Над 1 година', NULL, NULL, 2, 'item', 'C', '{07300,07002}', NULL, '{full}'),
  ('nsi-2025-balance', 1320, '07400', 'Задължения към доставчици', NULL, NULL, 1, 'total', 'C', '{07000}', NULL, '{full}'),
  ('nsi-2025-balance', 1330, '07401', 'До 1 година', NULL, NULL, 2, 'item', 'C', '{07400,07001}', NULL, '{full}'),
  ('nsi-2025-balance', 1340, '07402', 'Над 1 година', NULL, NULL, 2, 'item', 'C', '{07400,07002}', NULL, '{full}'),
  ('nsi-2025-balance', 1350, '07500', 'Задължения по полици', NULL, NULL, 1, 'total', 'C', '{07000}', NULL, '{full}'),
  ('nsi-2025-balance', 1360, '07501', 'До 1 година', NULL, NULL, 2, 'item', 'C', '{07500,07001}', NULL, '{full}'),
  ('nsi-2025-balance', 1370, '07502', 'Над 1 година', NULL, NULL, 2, 'item', 'C', '{07500,07002}', NULL, '{full}'),
  ('nsi-2025-balance', 1380, '07600', 'Задължения към предприятия от група', NULL, NULL, 1, 'total', 'C', '{07000}', NULL, '{full}'),
  ('nsi-2025-balance', 1390, '07601', 'До 1 година', NULL, NULL, 2, 'item', 'C', '{07600,07001}', NULL, '{full}'),
  ('nsi-2025-balance', 1400, '07602', 'Над 1 година', NULL, NULL, 2, 'item', 'C', '{07600,07002}', NULL, '{full}'),
  ('nsi-2025-balance', 1410, '07700', 'Задължения, свързани с асоциирани и смесени предприятия', NULL, NULL, 1, 'total', 'C', '{07000}', NULL, '{full}'),
  ('nsi-2025-balance', 1420, '07701', 'До 1 година', NULL, NULL, 2, 'item', 'C', '{07700,07001}', NULL, '{full}'),
  ('nsi-2025-balance', 1430, '07702', 'Над 1 година', NULL, NULL, 2, 'item', 'C', '{07700,07002}', NULL, '{full}'),
  ('nsi-2025-balance', 1440, '07800', 'Други задължения', NULL, NULL, 1, 'total', 'C', '{07000}', NULL, '{full}'),
  ('nsi-2025-balance', 1450, '07801', 'До 1 година', NULL, NULL, 2, 'item', 'C', '{07800,07001}', NULL, '{full}'),
  ('nsi-2025-balance', 1460, '07802', 'Над 1 година', NULL, NULL, 2, 'item', 'C', '{07800,07002}', NULL, '{full}'),
  ('nsi-2025-balance', 1470, 'H21', 'в това число:', NULL, NULL, 2, 'heading', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 1480, '07810', 'Към персонала', NULL, NULL, 2, 'total', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 1490, '07811', 'До 1 година', NULL, NULL, 3, 'item', 'C', '{07810,07801}', NULL, '{full}'),
  ('nsi-2025-balance', 1500, '07812', 'Над 1 година', NULL, NULL, 3, 'item', 'C', '{07810,07802}', NULL, '{full}'),
  ('nsi-2025-balance', 1510, '07820', 'Осигурителни задължения', NULL, NULL, 2, 'total', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 1520, '07821', 'До 1 година', NULL, NULL, 3, 'item', 'C', '{07820,07801}', NULL, '{full}'),
  ('nsi-2025-balance', 1530, '07822', 'Над 1 година', NULL, NULL, 3, 'item', 'C', '{07820,07802}', NULL, '{full}'),
  ('nsi-2025-balance', 1540, '07830', 'Данъчни задължения', NULL, NULL, 2, 'total', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-balance', 1550, '07831', 'До 1 година', NULL, NULL, 3, 'item', 'C', '{07830,07801}', NULL, '{full}'),
  ('nsi-2025-balance', 1560, '07832', 'Над 1 година', NULL, NULL, 3, 'item', 'C', '{07830,07802}', NULL, '{full}'),
  ('nsi-2025-balance', 1570, '07900', 'Задължения по договори за оперативен лизинг', NULL, NULL, 1, 'total', 'C', '{07000}', NULL, '{full}'),
  ('nsi-2025-balance', 1580, '07901', 'До 1 година', NULL, NULL, 2, 'item', 'C', '{07900,07001}', NULL, '{full}'),
  ('nsi-2025-balance', 1590, '07902', 'Над 1 година', NULL, NULL, 2, 'item', 'C', '{07900,07002}', NULL, '{full}'),
  ('nsi-2025-balance', 1600, '07000', 'Общо за раздел В', NULL, 'В. Задължения', 0, 'total', 'C', '{08500}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 1610, '07001', 'До 1 година', NULL, NULL, 1, 'total', 'C', '{}', NULL, '{full,small}'),
  ('nsi-2025-balance', 1620, '07002', 'Над 1 година', NULL, NULL, 1, 'total', 'C', '{}', NULL, '{full,small}'),
  ('nsi-2025-balance', 1630, '08000', 'Г. Финансирания и приходи за бъдещи периоди', NULL, NULL, 0, 'total', 'C', '{08500}', NULL, '{full,small,micro}'),
  ('nsi-2025-balance', 1640, '08001', 'Финансирания', NULL, NULL, 1, 'item', 'C', '{08000}', NULL, '{full}'),
  ('nsi-2025-balance', 1650, '08002', 'Приходи за бъдещи периоди', NULL, NULL, 1, 'item', 'C', '{08000}', NULL, '{full}'),
  ('nsi-2025-balance', 1660, '08500', 'Сума на пасива (А+Б+В+Г)', NULL, NULL, 0, 'total', 'C', '{}', NULL, '{full,small,micro}'),
  ('nsi-2025-income', 10, 'S1001', 'Брутен финансов резултат', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["15100", "15200", "15300", "15400"], "minus": ["10100", "10200"]}'::jsonb, '{small}'),
  ('nsi-2025-income', 20, 'H22', 'А. Разходи', NULL, NULL, 0, 'heading', 'D', '{}', NULL, '{full,small}'),
  ('nsi-2025-income', 30, 'H23', 'I. Разходи за оперативна дейност', NULL, NULL, 1, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-income', 40, '10100', 'Намаление на запасите от продукция и незавършено производство', NULL, NULL, 2, 'item', 'D', '{10000}', NULL, '{full}'),
  ('nsi-2025-income', 50, '10200', 'Разходи за суровини, материали и външни услуги', NULL, NULL, 2, 'total', 'D', '{10000}', NULL, '{full}'),
  ('nsi-2025-income', 60, '10210', 'Суровини и материали', NULL, NULL, 3, 'item', 'D', '{10200}', NULL, '{full}'),
  ('nsi-2025-income', 70, '10220', 'Външни услуги', NULL, NULL, 3, 'item', 'D', '{10200}', NULL, '{full}'),
  ('nsi-2025-income', 80, '10300', 'Разходи за персонала', NULL, NULL, 2, 'total', 'D', '{10000}', NULL, '{full,small}'),
  ('nsi-2025-income', 90, 'H24', 'в това число:', NULL, NULL, 3, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-income', 100, '10310', 'Разходи за възнаграждения', NULL, NULL, 3, 'item', 'D', '{10300}', NULL, '{full,small}'),
  ('nsi-2025-income', 110, '10311', 'в т. ч. компенсируеми отпуски', NULL, NULL, 4, 'item', 'D', '{10310}', NULL, '{full}'),
  ('nsi-2025-income', 120, '10320', 'Разходи за осигуровки (към осигурителни фондове)', NULL, NULL, 3, 'item', 'D', '{10300}', NULL, '{full,small}'),
  ('nsi-2025-income', 130, '10321', 'от тях: осигуровки, свързани с пенсии', NULL, NULL, 4, 'item', 'D', '{10320}', NULL, '{full,small}'),
  ('nsi-2025-income', 140, '10400', 'Разходи за амортизация и обезценка', NULL, NULL, 2, 'total', 'D', '{10000}', NULL, '{full,small}'),
  ('nsi-2025-income', 150, '10410', 'Разходи за амортизация и обезценка на дълготрайни материални и нематериални активи', NULL, NULL, 3, 'total', 'D', '{10400}', NULL, '{full,small}'),
  ('nsi-2025-income', 160, '10411', 'Разходи за амортизация', NULL, NULL, 4, 'item', 'D', '{10410}', NULL, '{full,small}'),
  ('nsi-2025-income', 170, '10413', 'в т.ч. разходи за амортизация на активи с право на ползване по оперативен лизинг (само за предприятията, прилагащи МСС)', NULL, NULL, 5, 'item', 'D', '{10411}', NULL, '{full}'),
  ('nsi-2025-income', 180, '10412', 'Разходи от обезценка', NULL, NULL, 4, 'item', 'D', '{10410}', NULL, '{full,small}'),
  ('nsi-2025-income', 190, '10420', 'Разходи от обезценка на текущи (краткотрайни) активи', NULL, NULL, 3, 'item', 'D', '{10400}', NULL, '{full,small}'),
  ('nsi-2025-income', 200, '10500', 'Други разходи', NULL, NULL, 2, 'item', 'D', '{10000}', NULL, '{full,small}'),
  ('nsi-2025-income', 210, 'H25', 'в това число:', NULL, NULL, 3, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-income', 220, '10510', 'Балансова стойност на продадените активи', NULL, NULL, 3, 'item', 'D', '{10500}', NULL, '{full,small}'),
  ('nsi-2025-income', 230, '10520', 'Провизии', NULL, NULL, 3, 'item', 'D', '{10500}', NULL, '{full,small}'),
  ('nsi-2025-income', 240, '10000', 'Общо за група I', NULL, NULL, 1, 'total', 'D', '{13000}', NULL, '{full}'),
  ('nsi-2025-income', 250, 'H26', 'II. Финансови разходи', NULL, NULL, 1, 'heading', 'D', '{}', NULL, '{full,small}'),
  ('nsi-2025-income', 260, '11100', 'Разходи от обезценка на финансови активи, включително инвестициите, признати като текущи (краткосрочни) активи', NULL, NULL, 2, 'item', 'D', '{11000}', NULL, '{full,small}'),
  ('nsi-2025-income', 270, '11110', 'в т.ч. отрицателни разлики от промяна на валутни курсове', NULL, NULL, 3, 'item', 'D', '{11100}', NULL, '{full,small}'),
  ('nsi-2025-income', 280, '11200', 'Разходи за лихви и други финансови разходи', NULL, NULL, 2, 'item', 'D', '{11000}', NULL, '{full,small}'),
  ('nsi-2025-income', 290, 'H27', 'в това число:', NULL, NULL, 3, 'heading', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-income', 300, '11210', 'Разходи, свързани с предприятия от група', NULL, NULL, 3, 'item', 'D', '{11200}', NULL, '{full,small}'),
  ('nsi-2025-income', 310, '11220', 'Отрицателни разлики от операции с финансови активи', NULL, NULL, 3, 'item', 'D', '{11200}', NULL, '{full,small}'),
  ('nsi-2025-income', 320, '11201', 'от код 11200: разходи за лихви по оперативен лизинг (само за предприятията, прилагащи МСС)', NULL, NULL, 3, 'item', 'D', '{11200}', NULL, '{full}'),
  ('nsi-2025-income', 330, '11000', 'Общо за група II', NULL, NULL, 1, 'total', 'D', '{13000}', NULL, '{full}'),
  ('nsi-2025-income', 340, '14000', 'Б. Печалба от обичайна дейност', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["18000"], "minus": ["13000"], "clamp": "pos"}'::jsonb, '{full}'),
  ('nsi-2025-income', 350, '13000', 'Общо разходи (I + II)', NULL, NULL, 0, 'total', 'D', '{}', NULL, '{full}'),
  ('nsi-2025-income', 360, '14100', 'В. Счетоводна печалба (общо приходи - общо разходи)', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["18000"], "minus": ["13000"], "clamp": "pos"}'::jsonb, '{full,small}'),
  ('nsi-2025-income', 370, '14200', 'III. Разходи за данъци от печалбата', NULL, NULL, 0, 'item', 'D', '{}', NULL, '{full,small}'),
  ('nsi-2025-income', 380, '14300', 'IV. Други данъци, алтернативни на корпоративния данък', NULL, NULL, 0, 'item', 'D', '{}', NULL, '{full,small}'),
  ('nsi-2025-income', 390, '14400', 'Г. Печалба (В - III - IV)', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["18000"], "minus": ["13000", "14200", "14300"], "clamp": "pos"}'::jsonb, '{full,small}'),
  ('nsi-2025-income', 400, '14500', 'Всичко (Общо разходи + III + IV + Г)', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["13000", "14200", "14300", "14400"], "minus": []}'::jsonb, '{full}'),
  ('nsi-2025-income', 410, 'H28', 'А. Приходи', NULL, NULL, 0, 'heading', 'C', '{}', NULL, '{full,small}'),
  ('nsi-2025-income', 420, 'H29', 'I. Приходи от оперативна дейност', NULL, NULL, 1, 'heading', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-income', 430, '15100', 'Нетни приходи от продажби', NULL, NULL, 2, 'total', 'C', '{15000}', NULL, '{full}'),
  ('nsi-2025-income', 440, '15110', 'Продукция', NULL, NULL, 3, 'item', 'C', '{15100}', NULL, '{full}'),
  ('nsi-2025-income', 450, '15120', 'Стоки', NULL, NULL, 3, 'item', 'C', '{15100}', NULL, '{full}'),
  ('nsi-2025-income', 460, '15130', 'Услуги', NULL, NULL, 3, 'item', 'C', '{15100}', NULL, '{full}'),
  ('nsi-2025-income', 470, 'H30', 'в това число:', NULL, NULL, 4, 'heading', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-income', 480, '15131', 'Приходи от търговско-посредническа дейност', NULL, NULL, 4, 'item', 'C', '{15130}', NULL, '{full}'),
  ('nsi-2025-income', 490, '15132', 'Приходи от наеми', NULL, NULL, 4, 'item', 'C', '{15130}', NULL, '{full}'),
  ('nsi-2025-income', 500, '15133', 'Приходи от промишлени услуги, вкл. услуги по производство на ишлеме', NULL, NULL, 4, 'item', 'C', '{15130}', NULL, '{full}'),
  ('nsi-2025-income', 510, '15200', 'Увеличение на запасите от продукция и незавършено производство', NULL, NULL, 2, 'item', 'C', '{15000}', NULL, '{full}'),
  ('nsi-2025-income', 520, '15300', 'Разходи за придобиване на активи по стопански начин', NULL, NULL, 2, 'item', 'C', '{15000}', NULL, '{full}'),
  ('nsi-2025-income', 530, '15310', 'в т. ч. със строителен характер', NULL, NULL, 3, 'item', 'C', '{15300}', NULL, '{full}'),
  ('nsi-2025-income', 540, '15400', 'Други приходи', NULL, NULL, 2, 'item', 'C', '{15000}', NULL, '{full}'),
  ('nsi-2025-income', 550, 'H31', 'в това число:', NULL, NULL, 3, 'heading', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-income', 560, '15410', 'Приходи от финансирания', NULL, NULL, 3, 'item', 'C', '{15400}', NULL, '{full}'),
  ('nsi-2025-income', 570, '15411', 'от тях: от правителството', NULL, NULL, 4, 'item', 'C', '{15410}', NULL, '{full}'),
  ('nsi-2025-income', 580, '15420', 'Приходи от продажби на суровини и материали', NULL, NULL, 3, 'item', 'C', '{15400}', NULL, '{full}'),
  ('nsi-2025-income', 590, '15430', 'Приходи от продажби на дълготрайни активи', NULL, NULL, 3, 'item', 'C', '{15400}', NULL, '{full}'),
  ('nsi-2025-income', 600, '15000', 'Общо за група I', NULL, NULL, 1, 'total', 'C', '{18000}', NULL, '{full}'),
  ('nsi-2025-income', 610, 'H32', 'II. Финансови приходи', NULL, NULL, 1, 'heading', 'C', '{}', NULL, '{full,small}'),
  ('nsi-2025-income', 620, '16100', 'Приходи от участия в дъщерни, асоциирани и смесени предприятия', NULL, NULL, 2, 'item', 'C', '{16000}', NULL, '{full,small}'),
  ('nsi-2025-income', 630, '16110', 'в т. ч. приходи от участия в предприятия от група', NULL, NULL, 3, 'item', 'C', '{16100}', NULL, '{full,small}'),
  ('nsi-2025-income', 640, '16200', 'Приходи от други инвестиции и заеми, признати като нетекущи (дългосрочни) активи', NULL, NULL, 2, 'item', 'C', '{16000}', NULL, '{full,small}'),
  ('nsi-2025-income', 650, '16210', 'в т. ч. приходи от предприятия от група', NULL, NULL, 3, 'item', 'C', '{16200}', NULL, '{full,small}'),
  ('nsi-2025-income', 660, '16300', 'Други лихви и финансови приходи', NULL, NULL, 2, 'item', 'C', '{16000}', NULL, '{full,small}'),
  ('nsi-2025-income', 670, 'H33', 'в това число:', NULL, NULL, 3, 'heading', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-income', 680, '16310', 'Приходи от предприятия от група', NULL, NULL, 3, 'item', 'C', '{16300}', NULL, '{full,small}'),
  ('nsi-2025-income', 690, '16320', 'Положителни разлики от операции с финансови активи', NULL, NULL, 3, 'item', 'C', '{16300}', NULL, '{full,small}'),
  ('nsi-2025-income', 700, '16330', 'Положителни разлики от промяна на валутни курсове', NULL, NULL, 3, 'item', 'C', '{16300}', NULL, '{full,small}'),
  ('nsi-2025-income', 710, '16000', 'Общо за група II', NULL, NULL, 1, 'total', 'C', '{18000}', NULL, '{full}'),
  ('nsi-2025-income', 720, '19000', 'Б. Загуба от обичайна дейност', NULL, NULL, 0, 'calc', 'C', '{}', '{"plus": ["13000"], "minus": ["18000"], "clamp": "pos"}'::jsonb, '{full}'),
  ('nsi-2025-income', 730, '18000', 'Общо приходи (I + II)', NULL, NULL, 0, 'total', 'C', '{}', NULL, '{full}'),
  ('nsi-2025-income', 740, '19100', 'В. Счетоводна загуба (общо приходи - общо разходи)', NULL, NULL, 0, 'calc', 'C', '{}', '{"plus": ["13000"], "minus": ["18000"], "clamp": "pos"}'::jsonb, '{full,small}'),
  ('nsi-2025-income', 750, '19200', 'Г. Загуба (В + III + IV)', NULL, NULL, 0, 'calc', 'C', '{}', '{"plus": ["13000", "14200", "14300"], "minus": ["18000"], "clamp": "pos"}'::jsonb, '{full,small}'),
  ('nsi-2025-income', 760, '19500', 'Всичко (Общо приходи + Г)', NULL, NULL, 0, 'calc', 'C', '{}', '{"plus": ["18000", "19200"], "minus": []}'::jsonb, '{full}'),
  ('nsi-2025-income', 770, 'M1', 'Нетни приходи от продажби', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["15100"], "minus": []}'::jsonb, '{micro}'),
  ('nsi-2025-income', 780, 'M2', 'Други приходи', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["15200", "15300", "15400", "16000"], "minus": []}'::jsonb, '{micro}'),
  ('nsi-2025-income', 790, 'M3', 'Разходи за суровини, материали и външни услуги', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["10200"], "minus": []}'::jsonb, '{micro}'),
  ('nsi-2025-income', 800, 'M4', 'Разходи за персонала', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["10300"], "minus": []}'::jsonb, '{micro}'),
  ('nsi-2025-income', 810, 'M5', 'Разходи за амортизации и обезценки', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["10400"], "minus": []}'::jsonb, '{micro}'),
  ('nsi-2025-income', 820, 'M6', 'Други разходи', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["10100", "10500", "11000"], "minus": []}'::jsonb, '{micro}'),
  ('nsi-2025-income', 830, 'M7', 'Разходи за данъци', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["14200", "14300"], "minus": []}'::jsonb, '{micro}'),
  ('nsi-2025-income', 840, 'M8', 'Финансов резултат (печалба или загуба)', NULL, NULL, 0, 'calc', 'D', '{}', '{"plus": ["14400"], "minus": ["19200"]}'::jsonb, '{micro}');

ALTER TABLE app.company ADD COLUMN size_category text
  CHECK (size_category IN ('micro', 'small', 'medium', 'large'));

CREATE TABLE app.fs_mapping (
  office_id         uuid NOT NULL,
  company_id        uuid NOT NULL,
  id                uuid NOT NULL DEFAULT gen_random_uuid(),
  template_code     text NOT NULL REFERENCES app.fs_template (code),
  account_id        uuid NOT NULL,
  line_code         text NOT NULL,
  reverse_line_code text,
  updated_by        uuid NOT NULL DEFAULT app.current_user_id() REFERENCES app.users (id),
  updated_at        timestamptz NOT NULL DEFAULT now(),
  PRIMARY KEY (id),
  UNIQUE (company_id, template_code, account_id),
  FOREIGN KEY (office_id, company_id) REFERENCES app.company (office_id, id) ON DELETE RESTRICT,
  FOREIGN KEY (office_id, company_id, account_id) REFERENCES app.account (office_id, company_id, id),
  FOREIGN KEY (template_code, line_code) REFERENCES app.fs_line (template_code, code),
  FOREIGN KEY (template_code, reverse_line_code) REFERENCES app.fs_line (template_code, code),
  CHECK (reverse_line_code IS DISTINCT FROM line_code)
);

-- Accounts go only to article lines; the opposite-balance line must be on the other side
-- (a debit balance is an asset or an expense, a credit balance a liability or an income).
CREATE FUNCTION app.guard_fs_mapping() RETURNS trigger
LANGUAGE plpgsql SECURITY DEFINER SET search_path = pg_catalog, app AS $$
DECLARE
  main app.fs_line%ROWTYPE;
  rev app.fs_line%ROWTYPE;
BEGIN
  SELECT * INTO main FROM app.fs_line WHERE template_code = NEW.template_code AND code = NEW.line_code;
  IF main.kind IS DISTINCT FROM 'item' THEN
    RAISE EXCEPTION 'Ред % е сбор или заглавие: сметките се съпоставят само със статии.', NEW.line_code
      USING ERRCODE = '23514';
  END IF;
  IF NEW.reverse_line_code IS NOT NULL THEN
    SELECT * INTO rev FROM app.fs_line WHERE template_code = NEW.template_code AND code = NEW.reverse_line_code;
    IF rev.kind IS DISTINCT FROM 'item' OR rev.side = main.side THEN
      RAISE EXCEPTION 'Редът при обратно салдо трябва да е статия от другата страна.'
        USING ERRCODE = '23514';
    END IF;
  END IF;
  NEW.updated_by := app.current_user_id();
  NEW.updated_at := now();
  RETURN NEW;
END
$$;
CREATE TRIGGER guard BEFORE INSERT OR UPDATE ON app.fs_mapping
  FOR EACH ROW EXECUTE FUNCTION app.guard_fs_mapping();

ALTER TABLE app.fs_mapping ENABLE ROW LEVEL SECURITY, FORCE ROW LEVEL SECURITY;
CREATE POLICY fs_mapping_select ON app.fs_mapping FOR SELECT TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_view_accounting()));
CREATE POLICY fs_mapping_insert ON app.fs_mapping FOR INSERT TO app_user
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
              AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
              AND (SELECT app.can_manage_chart()));
CREATE POLICY fs_mapping_update ON app.fs_mapping FOR UPDATE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_manage_chart()))
  WITH CHECK (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id()));
CREATE POLICY fs_mapping_delete ON app.fs_mapping FOR DELETE TO app_user
  USING (office_id = (SELECT app.current_office_id()) AND company_id = (SELECT app.current_company_id())
         AND (SELECT app.has_company_access(app.current_office_id(), app.current_company_id()))
         AND (SELECT app.can_manage_chart()));
GRANT SELECT, INSERT, DELETE, UPDATE (line_code, reverse_line_code) ON app.fs_mapping TO app_user;
CREATE TRIGGER audit AFTER INSERT OR UPDATE OR DELETE ON app.fs_mapping
  FOR EACH ROW EXECUTE FUNCTION app.audit_row();

-- migrate:down

DROP TABLE app.fs_mapping;
DROP FUNCTION app.guard_fs_mapping();
ALTER TABLE app.company DROP COLUMN size_category;
DROP TABLE app.fs_line;
DROP TABLE app.fs_template;
