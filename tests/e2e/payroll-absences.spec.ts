import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Fictitious identifier: ten digits that are no one's ЕГН (format check only, ADR-0044).
const EGN = `97${String(Date.now()).slice(-8)}`;

test('leave and sick days change the month’s pay; balance; delete (ADR-0047)', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const company = `Отпуски ${randomBytes(3).toString('hex')} ООД`;
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill(company);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
  await page.locator('body').press('Control+Shift+K');
  await page.keyboard.type(company);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(company);

  await page.goto('/payroll/employees');
  const settings = page.getByRole('form', { name: 'Настройки за ТРЗ' });
  await settings.getByLabel(/Основна икономическа дейност/).fill('70');
  await settings.getByLabel(/Код по КИД-2025/).fill('69');
  await settings.getByLabel(/Код по КИД-2025/).press('Enter');
  await expect(settings.getByText('Записано.')).toBeVisible();
  await page.getByLabel('Име, презиме, фамилия').fill('Петя Отпускова');
  await page.getByLabel('ЕГН / ЛНЧ').fill(EGN);
  await page.getByLabel('Дата на раждане').fill('1985-03-01');
  await page.getByLabel('ЕГН / ЛНЧ').press('Enter');
  await expect(page.getByRole('heading', { name: 'Петя Отпускова' })).toBeVisible();

  await page.getByLabel('Номер', { exact: true }).fill('2/2026');
  await page.getByLabel('Сключен на').fill('2026-01-05');
  await page.getByLabel('Начало').fill('2026-01-06');
  await page.getByLabel('Длъжност').fill('Счетоводител');
  await page.getByLabel('Код по НКПД').fill('24111001');
  await page.getByLabel('Основна месечна заплата (€)').fill('2000');
  await page.getByLabel('Основна месечна заплата (€)').press('Enter');
  const labour = page.getByRole('region', { name: /Трудов договор № 2\/2026/ });
  await expect(labour).toBeVisible();

  await labour.getByText(/^Отпуски и болнични/).click();
  const form = labour.getByRole('form', { name: 'Ново отсъствие' });
  await form.getByLabel('От', { exact: true }).fill('2026-03-09');
  await form.getByLabel('До (включително)').fill('2026-03-13');
  await form.getByLabel('До (включително)').press('Enter');
  const table = labour.getByRole('table', { name: 'Отсъствия' });
  await expect(table.getByRole('cell', { name: '09.03.2026', exact: true })).toBeVisible();

  await form.getByLabel('Вид').selectOption('sick');
  await form.getByLabel('От', { exact: true }).fill('2026-03-16');
  await form.getByLabel('До (включително)').fill('2026-03-18');
  await form.getByLabel('Номер на болничния лист').fill('Е20260001');
  await form.getByLabel('Номер на болничния лист').press('Enter');
  await expect(table.getByRole('cell', { name: 'Е20260001', exact: true })).toBeVisible();

  // Overlap is refused.
  await form.getByLabel('Вид').selectOption('paid_leave');
  await form.getByLabel('От', { exact: true }).fill('2026-03-18');
  await form.getByLabel('До (включително)').fill('2026-03-19');
  await form.getByLabel('До (включително)').press('Enter');
  await expect(form.getByText('Отсъствието се застъпва с друго, вече въведено.')).toBeVisible();

  const balance = labour.getByRole('table', { name: 'Остатък от отпуска' });
  await expect(balance.getByRole('row', { name: /2026 20 5 15/ })).toBeVisible();

  // March pay (worked out by hand in absences.int.test.ts).
  await labour.getByText('Пробно изчисление на заплатата').click();
  await labour.getByLabel('Месец').fill('2026-03');
  await labour.getByLabel('Месец').press('Enter');
  const pay = page.getByRole('table', { name: 'Изчисление на заплатата' });
  await expect(pay.getByRole('row', { name: /Платен годишен отпуск .* 476,19/ })).toBeVisible();
  await expect(
    pay.getByRole('row', { name: /Болничен за сметка на работодателя .* 133,33/ }),
  ).toBeVisible();
  await expect(pay.getByRole('row', { name: /Нетно възнаграждение 1 447,05/ })).toBeVisible();
  const url = page.url();

  // Delete the sick sheet through the confirmation dialog.
  const region = page.getByRole('region', { name: /Трудов договор № 2\/2026/ });
  await region.getByText(/^Отпуски и болнични/).click();
  await region.getByRole('button', { name: /Изтрий: Болничен/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Изтрий' }).click();
  await expect(region.getByRole('cell', { name: 'Е20260001', exact: true })).toHaveCount(0);

  await checkThemes(page, context, { 'absences-pay': url });
});
