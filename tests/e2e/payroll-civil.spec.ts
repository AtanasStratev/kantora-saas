import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Fictitious identifier: ten digits that are no one's ЕГН (format check only, ADR-0044).
const EGN = `96${String(Date.now()).slice(-8)}`;

test('civil contract payments and the month’s calculation (ADR-0048)', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const company = `Граждански ${randomBytes(3).toString('hex')} ООД`;
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill(company);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
  await page.locator('body').press('Control+Shift+K');
  await page.keyboard.type(company);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(company);

  await page.goto('/payroll/employees');
  await page.getByLabel('Име, презиме, фамилия').fill('Гриша Гражданов');
  await page.getByLabel('ЕГН / ЛНЧ').fill(EGN);
  await page.getByLabel('Дата на раждане').fill('1985-03-01');
  await page.getByLabel('ЕГН / ЛНЧ').press('Enter');
  await expect(page.getByRole('heading', { name: 'Гриша Гражданов' })).toBeVisible();

  await page.getByLabel('Вид договор').selectOption('civil');
  await page.getByLabel('Номер', { exact: true }).fill('ГД-1');
  await page.getByLabel('Сключен на').fill('2026-03-02');
  await page.getByLabel('Начало').fill('2026-03-02');
  await page.getByLabel('Край (празно при безсрочен)').fill('2026-03-31');
  await page.getByLabel('Какво се възлага').fill('Изготвяне на анализ');
  await page.getByLabel('Възнаграждение (€)').fill('1000');
  await page.getByLabel('Възнаграждение (€)').press('Enter');
  const civil = page.getByRole('region', { name: /Граждански договор № ГД-1/ });
  await expect(civil).toBeVisible();

  await civil.getByText(/^Плащания/).click();
  const form = civil.getByRole('form', { name: 'Ново плащане' });
  // Before signing: refused by the database.
  await form.getByLabel('Дата на плащането').fill('2026-03-01');
  await form.getByLabel('Брутна сума (€)').fill('1000');
  await form.getByLabel('Брутна сума (€)').press('Enter');
  await expect(form.getByText('Плащането е преди сключването на договора.')).toBeVisible();
  await form.getByLabel('Дата на плащането').fill('2026-03-31');
  await form.getByLabel('Документ (по желание)').fill('РКО-7');
  await form.getByLabel('Документ (по желание)').press('Enter');
  const table = civil.getByRole('table', { name: 'Плащания' });
  await expect(table.getByRole('cell', { name: 'РКО-7', exact: true })).toBeVisible();

  // The month (worked out by hand in payroll-civil.test.ts).
  await page.getByText('Изчисление по граждански договори за месец').click();
  await page.getByLabel('Месец на плащане').fill('2026-03');
  await page.getByLabel('Месец на плащане').press('Enter');
  const calc = page.getByRole('table', { name: 'Изчисление по граждански договори' });
  await expect(calc.getByRole('row', { name: /Нормативно признати разходи 250,00/ })).toBeVisible();
  await expect(calc.getByRole('row', { name: /Удръжки за осигуровки 89,85/ })).toBeVisible();
  await expect(calc.getByRole('row', { name: /Авансов данък 66,02/ })).toBeVisible();
  await expect(calc.getByRole('row', { name: /За получаване 844,13/ })).toBeVisible();
  await expect(calc.getByText(/заболяване|Безработица/)).toHaveCount(0);
  await checkThemes(page, context, { 'civil-pay': page.url() });

  await page.goto(page.url());

  const region = page.getByRole('region', { name: /Граждански договор № ГД-1/ });
  await region.getByText(/^Плащания/).click();
  await region.getByRole('button', { name: /Изтрий: плащане от 31.03.2026/ }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Изтрий' }).click();
  await expect(region.getByRole('cell', { name: 'РКО-7', exact: true })).toHaveCount(0);
});
