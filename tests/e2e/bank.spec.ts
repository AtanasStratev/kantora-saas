import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { encodeCp1251 } from '../../packages/domain/src/cp1251';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// A fictitious IBAN with valid check digits (ISO 13616); the account code is test data.
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};

test.describe('bank accounts, keyboard first', () => {
  test('add an account with an encrypted IBAN; a duplicate is refused; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Банка ${randomBytes(3).toString('hex')} ООД`;
    await page.goto('/companies');
    await page.getByLabel('Наименование').fill(company);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
    await page.locator('body').press('Control+Shift+K');
    await page.keyboard.type(company);
    await page.keyboard.press('Enter');
    await expect(page.locator('header')).toContainText(company);
    await page.goto('/accounts');
    await page.getByLabel('Код').fill('503');
    await page.getByLabel('Наименование').fill('Разплащателна сметка в евро');
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name: 'Разплащателна сметка в евро' })).toBeVisible();

    // g b → bank accounts.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('body').press('g');
    await page.locator('body').press('b');
    await expect(page).toHaveURL('/bank');
    await expect(page.getByText('Няма въведени банкови сметки')).toBeVisible();
    const value = iban('TEST00000000000001');
    await page.getByLabel('Наименование').fill('Разплащателна');
    await page.getByLabel('Банка', { exact: true }).fill('Тест банка');
    await page.getByLabel('IBAN').fill(value.toLowerCase());
    await page.getByLabel('Сметка от сметкоплана').selectOption({
      label: '503 Разплащателна сметка в евро',
    });
    await page.getByLabel('Наименование').press('Enter');
    const row = page.getByRole('row', { name: /Разплащателна Тест банка/ });
    await expect(row).toContainText(value.replace(/(.{4})/g, '$1 ').trim());
    await expect(row).toContainText('EUR');

    // The same IBAN again, and a wrong check digit.
    await page.getByLabel('Наименование').fill('Втора');
    await page.getByLabel('IBAN').fill(value);
    await page.getByLabel('Сметка от сметкоплана').selectOption({
      label: '503 Разплащателна сметка в евро',
    });
    await page.getByLabel('Наименование').press('Enter');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Тази банкова сметка вече е въведена.' }),
    ).toBeVisible();
    await page.getByLabel('IBAN').fill('BG00TEST00000000000001');
    await page.getByLabel('Наименование').press('Enter');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Грешна контролна сума на IBAN.' }),
    ).toBeVisible();

    // A statement in CSV, windows-1251 as Bulgarian banks often export (fictitious data).
    const y = new Date().getFullYear();
    const csv = [
      'Дата;Дебит;Кредит;Контрагент;IBAN;Основание;Референция',
      `01.12.${y};;1 200,50;Клиент ООД;${iban('TEST00000000000099')};Плащане по фактура 0000000123;REF-1`,
      `02.12.${y};300,00;;Доставчик ЕООД;;Наем за декември;REF-2`,
    ].join('\r\n');
    const upload = {
      name: 'izvlechenie.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(encodeCp1251(csv)),
    };
    await page.getByRole('link', { name: 'Внос на извлечение' }).click();
    await expect(page).toHaveURL('/bank/import');
    await page.getByLabel('Файл (.csv или .xlsx)').setInputFiles(upload);
    await page.getByRole('button', { name: 'Прочети файла' }).press('Enter');
    await expect(page.getByRole('table', { name: 'Първите редове на файла' })).toContainText(
      'Клиент ООД',
    );
    await page.getByLabel('Дебит (плащания)').selectOption({ label: 'B: Дебит' });
    await page.getByLabel('Кредит (постъпления)').selectOption({ label: 'C: Кредит' });
    await page.getByLabel('Контрагент', { exact: true }).selectOption({ label: 'D: Контрагент' });
    await page.getByLabel('IBAN на контрагента').selectOption({ label: 'E: IBAN' });
    await page.getByLabel('Основание').selectOption({ label: 'F: Основание' });
    await page.getByLabel('Референция на банката').selectOption({ label: 'G: Референция' });
    await page.getByRole('button', { name: 'Преглед' }).press('Enter');
    await expect(page.getByText('Ще бъдат внесени 2 реда.')).toBeVisible();
    const preview = page.getByRole('table', { name: 'Редове за внос' });
    await expect(preview).toContainText(/1\s200,50/);
    await expect(preview).toContainText('300,00');
    await page.getByRole('button', { name: 'Внеси' }).press('Enter');
    await expect(page.getByText('Извлечението е внесено.')).toBeVisible();
    const importUrl = '/bank/import';

    // The same file again: refused, and the mapping was remembered.
    await page.goto(importUrl);
    await page.getByLabel('Файл (.csv или .xlsx)').setInputFiles(upload);
    await page.getByRole('button', { name: 'Прочети файла' }).press('Enter');
    await expect(page.getByLabel('Референция на банката')).toHaveValue('6');
    await page.getByRole('button', { name: 'Преглед' }).press('Enter');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Този файл вече е внесен' }),
    ).toBeVisible();

    await page.goto('/bank');
    await page.getByRole('link', { name: 'izvlechenie.csv' }).click();
    await expect(page).toHaveURL(/\/bank\/statements\/[0-9a-f-]{36}$/);
    const statementUrl = new URL(page.url()).pathname;
    const lines = page.getByRole('table', { name: 'Редове на извлечението' });
    await expect(lines).toContainText('Плащане по фактура 0000000123');
    await expect(lines).toContainText('за разнасяне');

    await checkThemes(page, context, {
      bank: '/bank',
      'bank-import': importUrl,
      'bank-statement': statementUrl,
    });
  });
});
