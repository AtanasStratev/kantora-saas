import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { startIn } from './company-year';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Fictitious identifier: ten digits that are no one's ЕГН (format check only, ADR-0044).
const EGN = `94${String(Date.now()).slice(-8)}`;
// Test chart: the codes are data typed by the user, not defaults of the program.
const ACCOUNTS = [
  ['604', 'Разходи за заплати', 'Разходи за заплати (брутно по трудови договори)'],
  ['605', 'Разходи за осигуровки', 'Разходи за осигуровки за сметка на работодателя'],
  ['421', 'Персонал', 'Задължения към персонала (за получаване)'],
  ['4611', 'ДОО', 'Задължения към ДОО'],
  ['4612', 'УПФ', 'Задължения към УПФ (ДЗПО)'],
  ['4613', 'Здравно осигуряване', 'Задължения за здравно осигуряване'],
  ['454', 'Данък по ЗДДФЛ', 'Задължения за данък върху доходите'],
] as const;

test('the approved register is posted as one entry (ADR-0050)', async ({ page, context }) => {
  test.setTimeout(300_000);
  const company = `Осчетоводяване ${randomBytes(3).toString('hex')} ООД`;
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill(company);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
  await startIn(company, 2026);
  await page.locator('body').press('Control+Shift+K');
  await page.keyboard.type(company);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(company);

  await page.goto('/accounts');
  for (const [code, name] of ACCOUNTS) {
    await page.getByLabel('Код').fill(code);
    await page.getByLabel('Наименование').fill(name);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  }

  await page.goto('/payroll/employees');
  const settings = page.getByRole('form', { name: 'Настройки за ТРЗ' });
  await settings.getByLabel(/Основна икономическа дейност/).fill('70');
  await settings.getByLabel(/Код по КИД-2025/).fill('69');
  await settings.getByLabel(/Код по КИД-2025/).press('Enter');
  await expect(settings.getByText('Записано.')).toBeVisible();
  await page.getByLabel('Име, презиме, фамилия').fill('Анна Трудова');
  await page.getByLabel('ЕГН / ЛНЧ').fill(EGN);
  await page.getByLabel('Дата на раждане').fill('1985-03-01');
  await page.getByLabel('ЕГН / ЛНЧ').press('Enter');
  await expect(page.getByRole('heading', { name: 'Анна Трудова' })).toBeVisible();
  await page.getByLabel('Номер', { exact: true }).fill('1/2026');
  await page.getByLabel('Сключен на').fill('2026-01-05');
  await page.getByLabel('Начало').fill('2026-01-06');
  await page.getByLabel('Длъжност').fill('Счетоводител');
  await page.getByLabel('Код по НКПД').fill('24111001');
  await page.getByLabel('Основна месечна заплата (€)').fill('2000');
  await page.getByLabel('Основна месечна заплата (€)').press('Enter');
  await expect(page.getByRole('region', { name: /Трудов договор № 1\/2026/ })).toBeVisible();

  await page.goto('/payroll/runs?month=2026-03');
  await page.getByRole('button', { name: 'Изчисли ведомостта' }).click();
  await expect(page.getByRole('table', { name: 'Ведомост' })).toBeVisible();
  await page.getByRole('button', { name: 'Одобри…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Одобри' }).click();
  await expect(page.getByText(/чака осчетоводяване от счетоводител/)).toBeVisible();

  // g u → the payroll in the ledger.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('g');
  await page.keyboard.press('u');
  await expect(page.getByRole('heading', { name: 'Заплати в счетоводството' })).toBeVisible();
  const form = page.getByRole('form', { name: 'Сметки за заплатите' });
  for (const [code, name, role] of ACCOUNTS) {
    await form.getByLabel(role).selectOption({ label: `${code} ${name}` });
  }
  await form.getByRole('button', { name: 'Запази сметките' }).click();
  await expect(form.getByText('Настройките са запазени.')).toBeVisible();

  const queue = page.getByRole('table', { name: 'Ведомости за осчетоводяване' });
  // Dt = 2000 wages + 378.40 employer contributions
  await expect(
    queue.getByRole('row', { name: /март 2026 г\. 1 \(одобрена\) 2\s378,40/u }),
  ).toBeVisible();
  await checkThemes(page, context, { 'payroll-posting': page.url() });
  await page.goto(page.url());

  await page
    .getByRole('button', { name: /Осчетоводи ведомостта за март 2026 г\., версия 1/ })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Осчетоводи' }).click();
  await expect(queue.getByRole('row', { name: /№ \d+ осчетоводена/ })).toBeVisible();

  await page.goto('/payroll/runs?month=2026-03');
  await expect(page.getByText(/· осчетоводена/)).toBeVisible();
});
