import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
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
    test.setTimeout(180_000);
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

    await checkThemes(page, context, { bank: '/bank' });
  });
});
