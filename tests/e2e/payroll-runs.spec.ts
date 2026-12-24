import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Fictitious identifier: ten digits that are no one's ЕГН (format check only, ADR-0044).
const EGN = `95${String(Date.now()).slice(-8)}`;

test('payroll register: calculate, approve, export, correction (ADR-0049)', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const company = `Ведомост ${randomBytes(3).toString('hex')} ООД`;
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
  await page.getByLabel('Сключен на').fill('2026-01-05');
  await page.getByLabel('Начало').fill('2026-01-06');
  await page.getByLabel('Длъжност').fill('Счетоводител');
  await page.getByLabel('Код по НКПД').fill('24111001');
  await page.getByLabel('Основна месечна заплата (€)').fill('2000');
  await page.getByLabel('Основна месечна заплата (€)').press('Enter');
  await expect(page.getByRole('region', { name: /Трудов договор № 1\/2026/ })).toBeVisible();

  // g w goes to the registers.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.keyboard.press('g');
  await page.keyboard.press('w');
  await expect(page.getByRole('heading', { name: 'Ведомости за заплати' })).toBeVisible();
  await page.getByLabel('Месец', { exact: true }).fill('2026-03');
  await page.getByLabel('Месец', { exact: true }).press('Enter');
  await page.getByRole('button', { name: 'Изчисли ведомостта' }).click();
  const register = page.getByRole('table', { name: 'Ведомост' });
  // 2000 for 21 of 21 days (hand-computed in payroll-runs.int.test.ts)
  await expect(
    register.getByRole('row', {
      name: /Анна Трудова .* 2\s000,00 275,60 172,44 1\s551,96 378,40/u,
    }),
  ).toBeVisible();
  await expect(register.getByRole('row', { name: /Общо 1 фиш 2\s000,00/u })).toBeVisible();

  const xlsx = await page.request.get(
    (await page.getByRole('link', { name: 'Excel', exact: true }).getAttribute('href')) ?? '',
  );
  expect(xlsx.status()).toBe(200);
  expect(xlsx.headers()['content-type']).toContain('spreadsheetml');
  const slip = await page.request.get(
    (await page.getByRole('link', { name: /PDF: фиш на Анна Трудова/ }).getAttribute('href')) ?? '',
  );
  expect(slip.status()).toBe(200);
  expect((await slip.body()).subarray(0, 4).toString()).toBe('%PDF');
  writeFileSync(test.info().outputPath('slip.pdf'), await slip.body());

  await checkThemes(page, context, { 'payroll-run': page.url() });
  await page.goto(page.url());

  await page.getByRole('button', { name: 'Одобри…' }).click();
  await page.getByRole('dialog').getByRole('button', { name: 'Одобри' }).click();
  await expect(page.getByText('одобрена', { exact: true }).first()).toBeVisible();
  await expect(page.getByRole('button', { name: 'Одобри…' })).toHaveCount(0);

  // A correction needs a reason and becomes version 2.
  await page.getByRole('button', { name: 'Нова версия (поправка)' }).click();
  await expect(
    page.getByText('Ведомостта за месеца е одобрена. За поправка въведете основание.'),
  ).toBeVisible();
  await page.getByLabel('Основание за поправката').fill('Проверка на поправка');
  await page.getByLabel('Основание за поправката').press('Enter');
  await expect(page.getByRole('navigation', { name: 'Версии' })).toContainText('Версия 2: чернова');
  await expect(page.getByRole('navigation', { name: 'Версии' })).toContainText(
    'Версия 1: одобрена',
  );
});
