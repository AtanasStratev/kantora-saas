import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

async function addAccount(page: Page, code: string, name: string) {
  await page.getByLabel('Код').fill(code);
  await page.getByLabel('Наименование').fill(name);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
}

test('SAF-T mapping: suggestions, a choice for 602, readiness (ADR-0055)', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const company = `SAF-T ${randomBytes(3).toString('hex')} ООД`;
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill(company);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
  await page.locator('body').press('Control+Shift+K');
  await page.keyboard.type(company);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(company);

  await page.goto('/accounts');
  await addAccount(page, '411', 'Клиенти');
  await addAccount(page, '4532', 'ДДС за продажбите');
  await addAccount(page, '602', 'Разходи за външни услуги');

  await page.getByRole('link', { name: 'Съпоставяне със SAF-T' }).click();
  await expect(page.getByRole('heading', { name: /Съпоставяне със SAF-T/ })).toBeVisible();
  await expect(page.getByText('Съпоставени 0 от 3 сметки.')).toBeVisible();
  await expect(page.getByText(/изберете: 60201, 60202/)).toBeVisible();
  await expect(
    page.getByText('Фирмата няма ЕИК (RegistrationNumber в заглавната част).'),
  ).toBeVisible();

  // Fill the two single matches, then review them.
  await page.getByRole('button', { name: 'Попълни предложенията (2)' }).click();
  await expect(page.getByText('Попълнени са 2 сметки. Прегледайте ги.')).toBeVisible();
  await expect(page.getByText('Съпоставени 2 от 3 сметки.')).toBeVisible();

  // 602 is not an NRA code: the database refuses it; 60202 (наем) is accepted, by keyboard.
  const code602 = page.getByLabel('Код по SAF-T на сметка 602');
  await code602.fill('602');
  await code602.press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Кодът 602' })).toContainText(
    'го няма в номенклатурата',
  );
  await code602.fill('60202');
  await page.getByLabel('Вид на сметка 602 по SAF-T').selectOption('Active');
  await code602.press('Enter');
  await expect(page.getByText('Съпоставени 3 от 3 сметки.')).toBeVisible();
  await expect(
    page.getByRole('cell', { name: 'Разходи за наем, включително оперативен лизинг' }),
  ).toBeVisible();

  await checkThemes(page, context, { 'saft-mapping': '/accounts/saft' });
});
