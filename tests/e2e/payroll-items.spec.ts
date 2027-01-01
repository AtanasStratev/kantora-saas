import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Fictitious identifier: ten digits that are no one's ЕГН (format check only, ADR-0044).
const EGN = `90${String(Date.now()).slice(-8)}`;

test('additions and deductions: enter, see them in the pay slip, stop one (ADR-0081)', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const company = `Добавки ${randomBytes(3).toString('hex')} ООД`;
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

  await page.getByRole('link', { name: 'Добавки и удръжки', exact: true }).last().click();
  await expect(page).toHaveURL(/payroll\/items/);
  await page.getByLabel('Месец', { exact: true }).fill('2026-03');
  await page.getByLabel('Месец', { exact: true }).press('Enter');
  await expect(
    page.getByRole('heading', { name: 'Добавки и удръжки — март 2026 г.' }),
  ).toBeVisible();

  // The form with the keyboard only.
  const form = page.getByRole('form', { name: 'Нова добавка или удръжка' });
  const person = form.getByLabel('Служител');
  await person.selectOption({ label: 'Анна Трудова (ТД № 1/2026)' });
  await form.getByLabel('Вид').selectOption({ label: 'Премия (бонус)' });
  await expect(form.getByText(/Осигурява се, облага се с данък/)).toBeVisible();
  await form.getByLabel('Сума (€)').fill('500');
  await form.getByLabel('Сума (€)').press('Enter');
  await expect(form.getByRole('status')).toHaveText('Записано: Премия (бонус).');
  await expect(person).toBeFocused();
  await form.getByLabel('Вид').selectOption({ label: 'Запор (без деца на издръжка)' });
  await expect(form.getByText(/над границата по ГПК, чл. 446/)).toBeVisible();
  await form.getByLabel('Сума (€)').fill('300');
  await form.getByLabel('Бележка (по желание)').fill('изп. дело 7');
  await form.getByLabel('Всеки месец от март 2026 г. нататък').press('Space');
  await expect(form.getByLabel('Последен месец (по желание)')).toBeVisible();
  await form.getByLabel('Сума (€)').press('Enter');
  const deductions = page.getByRole('table', { name: 'Удръжки' });
  await expect(
    deductions.getByRole('row', {
      name: /Анна Трудова .*Запор \(без деца на издръжка\): изп. дело 7/,
    }),
  ).toContainText('всеки месец от март 2026 г.');
  await expect(page.getByRole('table', { name: 'Добавки' })).toContainText('500,00');
  // A kind that is paid once offers no repetition.
  await form.getByLabel('Вид').selectOption({ label: 'Обезщетение за неизползван отпуск' });
  await expect(form.getByText(/Не се осигурява, облага се/)).toBeVisible();
  await expect(form.getByLabel(/Всеки месец от/)).toHaveCount(0);

  await checkThemes(page, context, { 'payroll-items': page.url() });
  await page.goto('/payroll/runs?month=2026-03');
  await page.getByRole('button', { name: 'Изчисли ведомостта' }).click();
  // 2500 insured up to 2 111,64: 290.99; tax on 2209.01 → 220.90; net 1988.11; less 300
  const row = page
    .getByRole('table', { name: 'Ведомост' })
    .getByRole('row', { name: /Анна Трудова/ });
  await expect(row).toContainText(/2\s500,00/u);
  await expect(row).toContainText('290,99');
  await expect(row).toContainText('220,90');
  await expect(row).toContainText(/1\s688,11/u);
  await expect(row).toContainText(/от 1\s988,11/u);
  await expect(row.getByText(/над допустимото/)).toHaveCount(0);
  const slip = await page.request.get(
    (await page.getByRole('link', { name: /PDF: фиш на Анна Трудова/ }).getAttribute('href')) ?? '',
  );
  expect(slip.status()).toBe(200);
  writeFileSync('test-results/payroll-items-slip.pdf', await slip.body());

  // Half of the net is 994.06: a second garnishment of 700 goes over it.
  await page.goto('/payroll/items?month=2026-03');
  await person.selectOption({ label: 'Анна Трудова (ТД № 1/2026)' });
  await form.getByLabel('Вид').selectOption({ label: 'Запор (без деца на издръжка)' });
  await form.getByLabel('Сума (€)').fill('700');
  await form.getByLabel('Сума (€)').press('Enter');
  await expect(form.getByRole('status')).toBeVisible();
  await page.goto('/payroll/runs?month=2026-03');
  await page.getByRole('button', { name: 'Преизчисли черновата' }).click();
  await expect(row).toContainText(
    /Запорите \(1\s000,00 €\) са над допустимото. Най-много 994,06 €/u,
  );
  await expect(page.getByText('Прегледайте ги преди одобрение.')).toBeVisible();
  await checkThemes(page, context, { 'payroll-items-run': page.url() });

  // Stopped with April as its last month: it is gone in May.
  await page.goto('/payroll/items?month=2026-04');
  await expect(page.getByRole('table', { name: 'Добавки' })).toHaveCount(0);
  await page
    .getByRole('button', { name: 'Спри: Запор (без деца на издръжка), Анна Трудова' })
    .click();
  await page.getByRole('dialog').getByRole('button', { name: 'Спри' }).click();
  await expect(deductions).toContainText('от март 2026 г. до април 2026 г.');
  await page.goto('/payroll/items?month=2026-05');
  await expect(page.getByText('Няма за този месец.')).toHaveCount(2);
  // The month with a register says that it has to be calculated anew.
  await page.goto('/payroll/items?month=2026-03');
  await expect(page.getByText('След промяна тук преизчислете черновата.')).toBeVisible();
});
