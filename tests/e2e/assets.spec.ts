import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Account codes, names and amounts are illustrative test data.
test.describe('fixed asset settings, keyboard first', () => {
  test('asset group with its accounts, a change, the asset policy; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(240_000);
    const company = `ДМА ${randomBytes(3).toString('hex')} ООД`;
    await page.goto('/companies');
    await page.getByLabel('Наименование').fill(company);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
    await page.locator('body').press('Control+Shift+K');
    await page.keyboard.type(company);
    await page.keyboard.press('Enter');
    await expect(page.locator('header')).toContainText(company);
    await page.goto('/accounts');
    for (const [code, name] of [
      ['204', 'Компютърна техника'],
      ['2414', 'Амортизация на компютърна техника'],
      ['603', 'Разходи за амортизация'],
      ['699', 'Други разходи'],
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }

    // g m → the asset settings.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('body').press('g');
    await page.locator('body').press('m');
    await expect(page).toHaveURL('/assets/settings');
    await expect(page.getByText('Няма групи активи')).toBeVisible();

    await page.getByLabel('Наименование на групата').fill('Компютри');
    await page.getByLabel('Сметка на актива').selectOption({ label: '204 Компютърна техника' });
    await page
      .getByLabel('Сметка на натрупаната амортизация')
      .selectOption({ label: '2414 Амортизация на компютърна техника' });
    await page
      .getByLabel('Сметка на разхода за амортизация')
      .selectOption({ label: '603 Разходи за амортизация' });
    await page.getByLabel('Данъчна категория (ЗКПО, чл. 55)').selectOption('4');
    await page.getByLabel('Полезен живот, години (по подразбиране)').fill('3');
    await page.getByLabel('Полезен живот, години (по подразбиране)').press('Enter');
    const row = page.getByRole('row', { name: /Компютри/ });
    await expect(row).toContainText('2414 Амортизация на компютърна техника');
    await expect(row).toContainText('IV');
    await expect(row).toContainText('3 г.');

    // The same account twice is refused.
    await page.getByLabel('Наименование на групата').fill('Грешна');
    await page.getByLabel('Сметка на актива').selectOption({ label: '204 Компютърна техника' });
    await page
      .getByLabel('Сметка на натрупаната амортизация')
      .selectOption({ label: '204 Компютърна техника' });
    await page
      .getByLabel('Сметка на разхода за амортизация')
      .selectOption({ label: '603 Разходи за амортизация' });
    await page.getByLabel('Наименование на групата').press('Enter');
    await expect(page.getByText(/трябва да са различни/)).toBeVisible();

    // Change: the useful life, from the keyboard.
    await page.getByRole('link', { name: 'Промени група „Компютри“' }).press('Enter');
    await expect(page.getByLabel('Наименование на групата')).toBeFocused();
    await page.getByLabel('Полезен живот, години (по подразбиране)').fill('4');
    await page.getByLabel('Полезен живот, години (по подразбиране)').press('Enter');
    await expect(page).toHaveURL('/assets/settings');
    await expect(page.getByRole('row', { name: /Компютри/ })).toContainText('4 г.');

    // The asset policy.
    await page.getByLabel('Праг на същественост по счетоводната политика').fill('500,00');
    await page
      .getByLabel('Начало на данъчната амортизация (ЗКПО, чл. 58, ал. 1)')
      .selectOption('next_month');
    await page
      .getByLabel('Сметка за балансовата стойност на отписаните активи')
      .selectOption({ label: '699 Други разходи' });
    await page.getByRole('button', { name: 'Запиши политиката' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Записано.' })).toBeVisible();
    await expect(page.locator('dl')).toContainText('500,00');
    await expect(page.locator('dl')).toContainText('от следващия месец');

    await checkThemes(page, context, { 'asset-settings': '/assets/settings' });
  });
});
