import { expect, test } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { readFileSync } from 'node:fs';
import { checkThemes } from './a11y';
import { registerOwner } from './helpers';
import { OWNER_STATE } from './owner';

/**
 * Експорт на данни (ADR-0068): the password, the ZIP as the user gets it, the history; then the
 * deletion of the office: read-only for all, and cancelled. A new office, because the shared
 * one must stay writable.
 */
test('the owner takes the whole office, asks for its deletion and cancels it', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  const officeName = `Експорт ${Date.now()}`;
  const owner = await registerOwner(page, officeName);
  for (const name of ['Първа: „А/Б“ ООД', 'Втора ЕООД']) {
    await page.goto('/companies');
    await page.getByLabel('Наименование').fill(name);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name })).toBeVisible();
  }
  // Without an export there is nothing to delete yet.
  await page.goto('/');
  await page.locator('body').press('Control+K');
  await page.keyboard.type('експорт на данни');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Експорт на данни' })).toBeVisible();
  await expect(page.getByText('Още нищо не е сваляно.')).toBeVisible();

  const askDeletion = async () => {
    await page.getByRole('checkbox', { name: /Всяка фирма е получила/ }).press('Space');
    await page.locator('#delete-password').fill(owner.password);
    await page.getByRole('button', { name: 'Поискай изтриване…' }).press('Enter');
    const dialog = page.getByRole('dialog');
    await expect(dialog.getByRole('button', { name: 'Поискай изтриване' })).toBeDisabled();
    await page.keyboard.type(officeName);
    await dialog.getByRole('button', { name: 'Поискай изтриване' }).press('Enter');
  };
  await askDeletion();
  await expect(page.getByText('Първо свалете пълния експорт на кантората.')).toBeVisible();
  await page.reload();

  const password = page.locator('#export-password');
  await expect(page.getByRole('combobox', { name: 'Какво да съдържа' })).toContainText(
    /Цялата кантора|Втора|Първа/,
  );
  await page.getByRole('combobox', { name: 'Какво да съдържа' }).press('Enter');
  await page.getByRole('option', { name: /Цялата кантора/ }).press('Enter');
  await password.fill('грешна-парола');
  await password.press('Enter');
  await expect(page.getByText('Паролата не е вярна.')).toBeVisible();

  await password.fill(owner.password);
  const [download] = await Promise.all([page.waitForEvent('download'), password.press('Enter')]);
  expect(download.suggestedFilename()).toMatch(/^Експорт \d+ \d{4}-\d{2}-\d{2}\.zip$/);
  const zip = unzipSync(readFileSync(await download.path()));
  const names = Object.keys(zip);
  expect(names).toEqual(
    expect.arrayContaining([
      'ПРОЧЕТИ МЕ.txt',
      'Кантора/office.csv',
      'Кантора/audit_log.csv',
      'Кантора/_съдържание.csv',
      '001 Втора ЕООД/Данни/company.csv',
      '002 Първа „А Б“ ООД/Данни/company.csv',
    ]),
  );
  // Nothing that Windows refuses to unpack.
  expect(names.filter((n) => /[\\:*?"<>|]|[. ]\/|\/\//.test(n))).toEqual([]);
  const text = (n: string) => strFromU8(zip[n] ?? new Uint8Array());
  expect(text('ПРОЧЕТИ МЕ.txt')).toContain(`кантора „${officeName}“`);
  expect(text('002 Първа „А Б“ ООД/Данни/company.csv')).toContain('Първа: „А/Б“ ООД');

  await expect(page.getByRole('cell', { name: /^готов, \d+ KB$/ })).toBeVisible({
    timeout: 15_000,
  });
  // The address of the download worked once.
  const again = await page.request.get(new URL(download.url()).href);
  expect(again.status()).toBe(403);
  expect(await again.text()).toContain('вече не важи');

  await askDeletion();
  await expect(page.getByText('Кантората е само за четене.')).toBeVisible();
  await expect(page.getByText(/всичко се изтрива завинаги\. Дотогава/)).toBeVisible();
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill('Късна ООД');
  await page.keyboard.press('Enter');
  await expect(page.getByText(/само за четене, защото е поискано/)).toBeVisible();

  await page.getByRole('link', { name: 'Експорт и отказ' }).press('Enter');
  await expect(page).toHaveURL(/\/data$/);
  await checkThemes(page, context, { 'data-deletion': '/data', 'data-readonly': '/companies' });
  await page.goto('/data');
  await page.getByRole('button', { name: 'Откажи изтриването' }).press('Enter');
  await expect(page.getByText('Кантората е само за четене.')).toBeHidden();
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill('Навреме ООД');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: 'Навреме ООД' })).toBeVisible();
});

test.describe('screen', () => {
  test.use({ storageState: OWNER_STATE });
  test('three themes', async ({ page, context }) => {
    test.setTimeout(120_000);
    await checkThemes(page, context, { 'data-export': '/data' });
  });
});
