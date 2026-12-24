import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Fictitious identifier: ten digits that are no one's ЕГН (format check only, ADR-0044).
const EGN = `93${String(Date.now()).slice(-8)}`;

test('annual tax equalisation (ADR-0051)', async ({ page, context }) => {
  test.setTimeout(300_000);
  const company = `Изравняване ${randomBytes(3).toString('hex')} ООД`;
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
  await page.getByLabel('Име, презиме, фамилия').fill('Анна Трудова');
  await page.getByLabel('ЕГН / ЛНЧ').fill(EGN);
  await page.getByLabel('Дата на раждане').fill('1985-03-01');
  await page.getByLabel('ЕГН / ЛНЧ').press('Enter');
  await expect(page.getByRole('heading', { name: 'Анна Трудова' })).toBeVisible();
  await page.getByLabel('Номер', { exact: true }).fill('1/2026');
  await page.getByLabel('Сключен на').fill('2026-11-30');
  await page.getByLabel('Начало').fill('2026-12-01');
  await page.getByLabel('Длъжност').fill('Счетоводител');
  await page.getByLabel('Код по НКПД').fill('24111001');
  await page.getByLabel('Основна месечна заплата (€)').fill('2000');
  await page.getByLabel('Основна месечна заплата (€)').press('Enter');
  await expect(page.getByRole('region', { name: /Трудов договор № 1\/2026/ })).toBeVisible();

  await page.goto('/payroll/runs?month=2026-12');
  await page.getByRole('button', { name: 'Изчисли ведомостта' }).click();
  await expect(page.getByRole('table', { name: 'Ведомост' })).toBeVisible();
  await page.getByRole('button', { name: 'Одобри…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Одобри' }).click();
  await expect(page.getByText(/чака осчетоводяване от счетоводител/)).toBeVisible();

  // g x → the equalisation.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('g');
  await page.keyboard.press('x');
  await expect(page.getByRole('heading', { name: 'Годишно изравняване на данъка' })).toBeVisible();
  await page.getByRole('link', { name: 'Данни: Анна Трудова' }).click();
  const form = page.getByRole('form', { name: 'Данни за изравняването: Анна Трудова' });
  await form.getByLabel('Данъчна основа при друг работодател (€)').fill('1000');
  await form.getByLabel('Удържан данък при друг работодател (€)').fill('90');
  await form.getByRole('button', { name: 'Запиши данните' }).click();
  await expect(form.getByText('Записано.', { exact: false })).toBeVisible();

  await page.getByRole('button', { name: 'Изчисли изравняването' }).click();
  const table = page.getByRole('table', { name: 'Изравняване по служители' });
  await expect(table).toBeVisible();
  // 10 % of the other employer's 1000 is 100, 90 withheld there → 10 to withhold.
  await expect(table.getByRole('row', { name: /Анна Трудова/ })).toContainText('10,00');
  await checkThemes(page, context, { 'payroll-equalisation': page.url() });
  await page.goto(page.url());

  await page.getByRole('button', { name: /Одобри изравняването за 2026 г\., версия 1/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Одобри' }).click();
  await expect(page.getByText(/за осчетоводяване от счетоводител/)).toBeVisible();
  await expect(page.getByRole('button', { name: 'Нова версия (поправка)' })).toBeVisible();

  await page.goto('/payroll/posting');
  await expect(
    page
      .getByRole('table', { name: 'Изравнявания за осчетоводяване' })
      .getByRole('row', { name: /2026 1 \(одобрена\) 10,00 0,00/ }),
  ).toBeVisible();
});
