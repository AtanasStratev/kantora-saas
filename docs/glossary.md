# Речник на термините

Интерфейсът е на български, а кодът, базата и коментарите са на английски.
Нов термин първо влиза тук, после в кода.

| Български | Английски (в кода) | Бележка |
|-----------|--------------------|---------|
| Кантора | `office` | Наемателят (tenant), който плаща абонамента |
| Потребител | `user` | |
| Членство в кантора | `office_membership` | Потребител + кантора + роля |
| Достъп до фирма | `company_access` | Кои фирми вижда потребителят |
| Фирма-клиент | `company` | Обслужваната фирма |
| Контрагент | `counterparty` | Клиент или доставчик на фирмата |
| ЕИК / БУЛСТАТ | `eik` | Единен идентификационен код |
| ДДС номер | `vat_number` | Напр. BG + ЕИК |
| Сметкоплан | `chart_of_accounts` | |
| Сметка | `account` | |
| Аналитичност | `analytic_dimension` | Контрагент, документ, обект, количество |
| Обект (място на разход) | `cost_object` | |
| Счетоводна статия | `journal_entry` | Заглавие на статията |
| Ред на статия | `journal_line` | Една сметка, Дт или Кт |
| Дебит / Кредит | `debit` / `credit` | |
| Сторно | `reversal` | |
| Шаблон на статия | `entry_template` | |
| Отчетна година | `fiscal_year` | |
| Отчетен период (месец) | `period` | |
| Заключен период | `period_lock` | |
| Оборотна ведомост | `trial_balance` | |
| Главна книга | `general_ledger` | |
| Хронологичен регистър | `chronological_register` | |
| Аналитична справка | `analytic_report` | |
| Извлечение по контрагент | `counterparty_statement` | |
| Функционална валута | `functional_currency` | EUR от 01.01.2026, BGN преди това |
| Отчетна валута на годината | `ledger_currency` | Валутата, в която се водят сумите за дадена година |
| Превалутиране (лев→евро) | `euro_conversion` | По ЗВЕРБ, чл. 12–13 |
| Преоценка на валутни позиции | `fx_revaluation` | |
| Курс | `exchange_rate` | |
| Мерна единица | `unit_of_measure` | |
| Параметър с дата на действие | `legal_parameter` | Ставки, прагове; `valid_from` / `valid_to` |
| Фактура | `invoice` | |
| Дебитно / кредитно известие | `debit_note` / `credit_note` | |
| Протокол по чл. 117 ЗДДС | `vat_document.kind = protocol` | |
| Митнически документ | `vat_document.kind = customs` | Код 07 в дневника, ADR-0079 |
| Отчет за извършените продажби | `vat_document.kind = sales_report` | Код 81 в дневника, ADR-0079 |
| Дневник на покупките | `purchase_ledger` | |
| Дневник на продажбите | `sales_ledger` | |
| Справка-декларация по ЗДДС | `vat_return` | |
| VIES декларация | `vies_declaration` | |
| Банково извлечение | `bank_statement` | |
| Банково движение | `bank_transaction` | |
| Разнасяне на плащане | `payment_allocation` | в банката: `bank-matching`, `Allocation` (ADR-0027) |
| Приходен / разходен касов ордер | `cash_receipt` / `cash_payment` | |
| Касова книга | `cash_book` | |
| ДМА (дълготраен материален актив) | `fixed_asset` | |
| Амортизационен план (счетоводен/данъчен) | `depreciation_plan` (`accounting` / `tax`) | |
| Отписване на актив | `asset_disposal` | |
| ГФО (годишен финансов отчет) | `annual_financial_statements` | |
| Баланс | `balance_sheet` | |
| Отчет за приходите и разходите (ОПР) | `income_statement` | |
| НСС / МСФО | `nas` / `ifrs` | Национални / международни стандарти |
| ГДД по ЗКПО | `corporate_tax_return` | |
| Пренос на салдата | `balance_carry_forward` | |
| Стандартен одитен файл (SAF-T) | `saft` | |
| Номенклатура (стока) | `item` | Минималният складов модел |
| Складово движение | `stock_movement` | |
| Служител | `employee` | |
| Трудов / граждански договор | `employment_contract` / `civil_contract` | |
| Ведомост за заплати | `payroll_run` | |
| Фиш | `payslip` | |
| Отпуск / болничен | `leave` / `sick_leave` | |
| Декларация обр. 1 / обр. 6 | `form1` / `form6` | |
| Уведомление по чл. 62 КТ | `art62_notification` | |
| Одитен журнал | `audit_log` | |
| Мярка на сметка / количество на ред | `quantity_unit` / `quantity` | ADR-0066 |
| Фонова задача | `job` | |
| Абонамент / плащане на абонамента | `subscription` / `subscription_payment` | ADR-0072 |
| Служебен профил (наш, за панела) | `panel_operator` | ADR-0072 |
| Внос / износ | `import` / `export` | |
