import { expect, test } from '@playwright/test';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

test('NRA SAF-T nomenclatures: browse by kind, search, page (ADR-0054)', async ({
  page,
  context,
}) => {
  test.setTimeout(180_000);
  await page.goto('/parameters');
  // Keyboard: the link to the nomenclatures is reachable and opens with Enter.
  await page.getByRole('link', { name: 'Номенклатури на НАП за SAF-T' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.getByRole('heading', { name: 'Номенклатури на НАП за SAF-T' })).toBeVisible();
  await expect(page.getByText(/Версия 1\.0\.3, в сила от 01\.11\.2026/)).toBeVisible();

  // Accounts are the default kind; 602 has only sub-codes.
  await expect(page.getByRole('link', { name: /Счетоводни сметки/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
  const search = page.getByLabel('Търсене по код или наименование');
  await search.fill('602');
  await search.press('Enter');
  await expect(page.getByRole('status')).toHaveText('12 записа');
  await expect(page.getByRole('cell', { name: 'Разходи за подизпълнители' })).toBeVisible();

  // Another kind, by name, case-insensitive.
  await page.getByRole('link', { name: /Мерни единици/ }).click();
  await expect(page).toHaveURL(/kind=uom/);
  await expect(page.getByRole('link', { name: /Мерни единици/ })).toHaveAttribute(
    'aria-current',
    'page',
  );
  await search.fill('БРОЙКА');
  await search.press('Enter');
  await expect(page.getByRole('cell', { name: 'H87', exact: true })).toBeVisible();

  // Paging through a large list.
  await page.getByRole('link', { name: /Комбинирана номенклатура/ }).click();
  await expect(page).toHaveURL(/kind=cn8/);
  await expect(page.getByRole('status')).toContainText('страница 1 от');
  await page.getByRole('link', { name: 'Следваща' }).click();
  await expect(page.getByRole('status')).toContainText('страница 2 от');

  await checkThemes(page, context, { 'saft-nomenclatures': '/parameters/saft?kind=tax' });
});
