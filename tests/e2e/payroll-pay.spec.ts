import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Fictitious identifier: ten digits that are no one's ЕГН (format check only, ADR-0044).
const EGN = `98${String(Date.now()).slice(-8)}`;

test('payroll settings and a trial month, keyboard first (ADR-0046)', async ({ page, context }) => {
  test.setTimeout(300_000);
  const company = `Пробна заплата ${randomBytes(3).toString('hex')} ООД`;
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
  await settings.getByLabel(/Код по КИД-2025/).fill('6');
  await settings.getByLabel(/Код по КИД-2025/).press('Enter');
  await expect(settings.getByText(/Кодът по КИД-2025 е от 2 цифри/)).toBeVisible();
  await settings.getByLabel(/Код по КИД-2025/).fill('69');
  await settings.getByLabel(/Код по КИД-2025/).press('Enter');
  await expect(settings.getByText('Записано.')).toBeVisible();

  await page.getByLabel('Име, презиме, фамилия').fill('Елена Пробна');
  await page.getByLabel('ЕГН / ЛНЧ').fill(EGN);
  await page.getByLabel('Дата на раждане').fill('1985-03-01');
  await page.getByLabel('ЕГН / ЛНЧ').press('Enter');
  await expect(page.getByRole('heading', { name: 'Елена Пробна' })).toBeVisible();

  await page.getByLabel('Номер', { exact: true }).fill('1/2026');
  await page.getByLabel('Сключен на').fill('2026-01-05');
  await page.getByLabel('Начало').fill('2026-01-06');
  await page.getByLabel('Длъжност').fill('Счетоводител');
  await page.getByLabel('Код по НКПД').fill('24111001');
  await page.getByLabel('Основна месечна заплата (€)').fill('2000');
  await page.getByLabel('Клас прослужено време (%)').fill('3');
  await page.getByLabel('Клас прослужено време (%)').press('Enter');
  const labour = page.getByRole('region', { name: /Трудов договор № 1\/2026/ });
  await expect(labour.getByRole('cell', { name: '3,00' })).toBeVisible();

  // Trial calculation for January 2026 (worked out by hand in payroll-preview.int.test.ts).
  await labour.getByText('Пробно изчисление на заплатата').click();
  await labour.getByLabel('Месец').fill('2026-01');
  await labour.getByLabel('Месец').press('Enter');
  const table = page.getByRole('table', { name: 'Изчисление на заплатата' });
  await expect(table).toBeVisible();
  await expect(table.getByRole('row', { name: /Брутно възнаграждение 1 957,00/ })).toBeVisible();
  await expect(table.getByRole('row', { name: /Нетно възнаграждение 1 518,60/ })).toBeVisible();
  await expect(page.getByText(/Отработени 19 от 20 работни дни/)).toBeVisible();
  const previewUrl = page.url();

  // The first month of 2027 (ADR-0076): 2000 + 3 % = 2060; contributions 172.63 + 45.32 + 65.92;
  // tax 10 % of 1776.13 = 177.61; net 1598.52.
  await page.getByLabel('Месец').fill('2027-01');
  await page.getByLabel('Месец').press('Enter');
  await expect(table.getByRole('row', { name: /Нетно възнаграждение 1 598,52/ })).toBeVisible();

  // A month without parameters is refused with the reason.
  await page.getByLabel('Месец').fill('2028-01');
  await page.getByLabel('Месец').press('Enter');
  await expect(page.getByText(/Няма параметри по закон за 01\.2028 г\./)).toBeVisible();

  await checkThemes(page, context, { 'pay-preview': previewUrl });
});
