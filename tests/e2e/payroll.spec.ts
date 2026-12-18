import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Fictitious identifiers: ten digits that are no one's ЕГН (format check only, ADR-0044).
const EGN = `99${String(Date.now()).slice(-8)}`;

test.describe('employees and contracts, keyboard first (ADR-0044)', () => {
  test('employee, labour contract, additional agreement, civil contract; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Заплати ${randomBytes(3).toString('hex')} ООД`;
    await page.goto('/companies');
    await page.getByLabel('Наименование').fill(company);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
    await page.locator('body').press('Control+Shift+K');
    await page.keyboard.type(company);
    await page.keyboard.press('Enter');
    await expect(page.locator('header')).toContainText(company);

    // g z → employees.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('body').press('g');
    await page.locator('body').press('z');
    await expect(page).toHaveURL('/payroll/employees');
    await expect(page.getByText('Няма въведени служители')).toBeVisible();

    await page.getByLabel('Име, презиме, фамилия').fill('Мария Тестова Иванова');
    await page.getByLabel('ЕГН / ЛНЧ').fill('12345');
    await page.getByLabel('Дата на раждане').fill('1985-04-12');
    await page.getByLabel('ЕГН / ЛНЧ').press('Enter');
    await expect(page.getByText('ЕГН е от 10 цифри.')).toBeVisible();
    await page.getByLabel('ЕГН / ЛНЧ').fill(EGN);
    await page.getByLabel('Адрес').fill('гр. Тестово, ул. Втора 2');
    await page.getByLabel('Адрес').press('Enter');
    await expect(page.getByRole('heading', { name: 'Мария Тестова Иванова' })).toBeVisible();
    const employeeUrl = page.url();
    await expect(page.getByText(EGN)).toBeVisible();

    // Labour contract.
    await page.getByLabel('Номер', { exact: true }).fill('12/2026');
    await page.getByLabel('Сключен на').fill('2026-01-05');
    await page.getByLabel('Начало').fill('2026-01-06');
    await page.getByLabel('Длъжност').fill('Счетоводител');
    await page.getByLabel('Код по НКПД').fill('24111001');
    await page.getByLabel('Основна месечна заплата (€)').fill('1 850,50');
    await page.getByLabel('Основна месечна заплата (€)').press('Enter');
    const labour = page.getByRole('region', { name: /Трудов договор № 12\/2026/ });
    await expect(labour).toBeVisible();
    await expect(labour.getByRole('cell', { name: '1 850,50' })).toBeVisible();

    // Additional agreement from 01.07.2026.
    await labour.getByText('Допълнително споразумение').click();
    await labour.getByLabel('В сила от').fill('2026-07-01');
    await labour.getByLabel('Номер на споразумението').fill('1');
    await labour.getByLabel('Длъжност').fill('Главен счетоводител');
    await labour.getByLabel('Код по НКПД').fill('24111002');
    await labour.getByLabel('Основна месечна заплата (€)').fill('2100');
    await labour.getByLabel('Работно време (часа на ден)').fill('9');
    await labour.getByLabel('Работно време (часа на ден)').press('Enter');
    await expect(labour.getByRole('alert')).toHaveText(
      'Работното време е от 1 до 8 часа на ден (КТ, чл. 136).',
    );
    await labour.getByLabel('Работно време (часа на ден)').fill('8');
    await labour.getByLabel('Работно време (часа на ден)').press('Enter');
    await expect(labour.getByRole('cell', { name: 'ДС 1' })).toBeVisible();
    await expect(labour.getByRole('cell', { name: '2 100,00' })).toBeVisible();

    // Civil contract.
    await page.getByLabel('Вид договор').selectOption('civil');
    await page.getByLabel('Номер', { exact: true }).fill('ГД-3');
    await page.getByLabel('Сключен на').fill('2026-03-01');
    await page.getByLabel('Начало').fill('2026-03-01');
    await page.getByLabel('Край (празно при безсрочен)').fill('2026-03-31');
    await page.getByLabel('Какво се възлага').fill('Изготвяне на анализ');
    await page.getByLabel('Възнаграждение (€)').fill('500');
    await page.getByLabel('Възнаграждение (€)').press('Enter');
    await expect(page.getByRole('region', { name: /Граждански договор № ГД-3/ })).toContainText(
      'Изготвяне на анализ · възнаграждение 500,00 €',
    );

    // The list shows only the last four digits.
    await page.goto('/payroll/employees');
    await expect(page.getByRole('cell', { name: `ЕГН …${EGN.slice(-4)}` })).toBeVisible();
    await expect(page.getByText(EGN)).toHaveCount(0);

    await checkThemes(page, context, {
      employees: '/payroll/employees',
      employee: employeeUrl,
    });
  });
});
