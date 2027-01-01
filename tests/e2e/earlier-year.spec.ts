import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { startIn } from './company-year';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

test('a company created in 2027 opens 2026 and then 2025, keyboard only', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const company = `Минала ${randomBytes(3).toString('hex')} ООД`;
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill(company);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
  await startIn(company, 2027);
  await page.locator('body').press('Control+Shift+K');
  await page.keyboard.type(company);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(company);

  // 2026 is not a year in leva: the conversion does not offer it.
  await page.goto('/journal/euro-conversion');
  await expect(page.getByText(/Фирмата започва от 2027 г\., вече в евро/)).toBeVisible();
  await expect(page.getByRole('button', { name: /Добави/ })).toHaveCount(0);

  await page.goto('/journal');
  await page.getByRole('button', { name: 'Отвори 2026 г.' }).press('Enter');
  const dialog = page.getByRole('dialog', { name: 'Отваряне на 2026 г.' });
  await expect(dialog).not.toContainText('в лева');
  await dialog.getByRole('button', { name: 'Отвори', exact: true }).press('Enter');
  await expect(page.getByRole('button', { name: 'Отвори 2025 г.' })).toBeVisible();

  await page.locator('body').press('Alt+P');
  await page.keyboard.type('дек 2026');
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText('декември 2026');
  await expect(page.locator('header')).toContainText('EUR');

  await page.getByRole('link', { name: 'Превалутиране BGN → EUR' }).click();
  await expect(page.getByText('Фирмата няма 2025 г. в лева')).toBeVisible();

  await checkThemes(page, context, { 'journal-open-year': '/journal' });
});
