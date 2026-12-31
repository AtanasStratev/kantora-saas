import { expect, test } from '@playwright/test';
import { readFileSync, writeFileSync } from 'node:fs';
import { registerOwner, signIn, type TestUser } from '../e2e/helpers';

/**
 * What a person sees before and after new keys or a new server (ADR-0078): check.mjs changes them in
 * between. Everything is invented (ADR-0044).
 */
const FILE = 'test-results-server/keys.json';
const NAME = 'Ключо Пробен Сменков';
const EGN = '9999000061';
const PHASE = process.env.KEYS_PHASE;

test('before: a company, an employee with a wage', async ({ page }) => {
  test.skip(PHASE !== 'before', 'only from check.mjs');
  const owner = await registerOwner(page, 'Кантора Ключ');
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill('Ключ ООД');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: 'Ключ ООД', exact: true })).toBeVisible();
  await page.goto('/payroll/employees');
  await page.getByLabel('Име, презиме, фамилия').fill(NAME);
  await page.getByLabel('ЕГН / ЛНЧ').fill(EGN);
  await page.getByLabel('Дата на раждане').fill('1985-04-12');
  await page.getByLabel('Адрес').fill('гр. Измислен');
  await page.getByLabel('Адрес').press('Enter');
  await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
  const url = new URL(page.url()).pathname;
  await page.getByLabel('Номер', { exact: true }).fill('1/2026');
  await page.getByLabel('Сключен на').fill('2026-01-05');
  await page.getByLabel('Начало').fill('2026-01-06');
  await page.getByLabel('Длъжност').fill('Счетоводител');
  await page.getByLabel('Код по НКПД').fill('24111001');
  await page.getByLabel('Основна месечна заплата (€)').fill('7391,46');
  await page.getByLabel('Основна месечна заплата (€)').press('Enter');
  await expect(page.getByRole('cell', { name: '7 391,46' })).toBeVisible();
  const cookies = await page.context().cookies();
  writeFileSync(FILE, JSON.stringify({ owner, url, cookies }));
});

test('after: the same password and phone, the same data, the same ЕГН is noticed', async ({
  page,
  context,
}) => {
  test.skip(PHASE !== 'after', 'only from check.mjs');
  const was = JSON.parse(readFileSync(FILE, 'utf8')) as {
    owner: TestUser;
    url: string;
    cookies: Parameters<typeof context.addCookies>[0];
  };
  // Who was signed in before the change is not any more.
  await context.addCookies(was.cookies);
  await page.goto('/companies');
  await expect(page).toHaveURL(/\/login/);
  await context.clearCookies();
  await signIn(page, was.owner);
  await expect(page.locator('header')).toContainText('Кантора Ключ');
  await page.goto('/audit');
  await expect(page.getByText('смяна на ключа').first()).toBeVisible();
  await page.goto('/payroll/employees');
  if (!(await page.getByLabel('ЕГН / ЛНЧ').isVisible())) {
    await page.keyboard.press('Control+Shift+K');
    await page.keyboard.type('Ключ ООД');
    await page.keyboard.press('Enter');
  }
  await page.getByLabel('Име, презиме, фамилия').fill('Друг Човек Пробен');
  await page.getByLabel('ЕГН / ЛНЧ').fill(EGN);
  await page.getByLabel('Дата на раждане').fill('1985-04-12');
  await page.getByLabel('Адрес').press('Enter');
  await expect(page.getByText(/вече (е|има)/).first()).toBeVisible();
  await page.goto(was.url);
  await expect(page.getByRole('heading', { name: NAME })).toBeVisible();
  await expect(page.getByRole('cell', { name: '7 391,46' })).toBeVisible();
  await expect(page.getByLabel('Адрес')).toHaveValue('гр. Измислен');
});
