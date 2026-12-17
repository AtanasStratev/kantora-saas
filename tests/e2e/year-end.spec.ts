import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Account codes, names and amounts are illustrative test data, not a prescribed chart.

async function period(page: Page, search: string, label: string) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator('body').press('Alt+P');
  await page.keyboard.type(search);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(label);
}

async function post(page: Page, date: string, rows: [string, 'D' | 'C', string][]) {
  await page.goto('/journal/new');
  const d = page.getByLabel(/Дата/);
  await d.press('Control+A');
  await page.keyboard.type(date);
  await page.keyboard.press('Enter');
  for (const [code, side, amount] of rows) {
    await page.keyboard.type(code);
    await expect(page.getByRole('option').first()).toBeVisible();
    await page.keyboard.press('Enter');
    if (side === 'C') await page.keyboard.press('Enter');
    await page.keyboard.type(amount);
    await page.keyboard.press('Enter');
    if (side === 'D') await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
  }
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText(/е осчетоводена/)).toBeVisible();
}

test.describe('year-end closing, keyboard first', () => {
  test('mark 6 and 7, close to 123, open 2027, undo by storno; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Приключване ${randomBytes(3).toString('hex')} ООД`;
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
      ['123', 'Печалби и загуби от текущата година'],
      ['401', 'Доставчици'],
      ['503', 'Разплащателна сметка'],
      ['602', 'Разходи за външни услуги'],
      ['703', 'Приходи от продажби на услуги'],
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }

    await period(page, 'дек 2026', 'декември 2026');
    await post(page, '10.12', [
      ['503', 'D', '5000'],
      ['703', 'C', '5000'],
    ]);
    await post(page, '15.12', [
      ['602', 'D', '1234,56'],
      ['401', 'C', '1234,56'],
    ]);

    // g y → the year-end page. Nothing is marked yet.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('body').press('g');
    await page.locator('body').press('y');
    await expect(page).toHaveURL('/year-end');
    await expect(page.getByRole('heading', { name: 'Годишно приключване 2026 г.' })).toBeVisible();
    await expect(
      page.getByText('Отбележете по-долу сметките за приходи и разходи, които се приключват.'),
    ).toBeVisible();

    // Mark by prefix: 6 and 7.
    await page.getByLabel('Сметки, започващи с').fill('6, 7');
    await page.getByLabel('Сметки, започващи с').press('Enter');
    await expect(page.getByText('Променени сметки: 2.')).toBeVisible();
    await expect(page.getByLabel('602 Разходи за външни услуги: приключва се')).toBeChecked();
    await expect(page.getByLabel('503 Разплащателна сметка: приключва се')).not.toBeChecked();
    const entry = page.getByRole('table', { name: 'Статия за приключването' });
    await expect(entry.getByRole('row', { name: /703/ })).toContainText('5 000,00');
    await expect(entry.getByRole('row', { name: /602/ })).toContainText('1 234,56');
    await expect(entry.getByRole('row', { name: /финансовия резултат/ })).toContainText('3 765,44');
    await expect(page.getByText('Печалба преди данъци')).toBeVisible();

    // Close: the result account, Ctrl+Enter.
    await page
      .getByLabel('Сметка за финансовия резултат')
      .selectOption({ label: '123 Печалби и загуби от текущата година' });
    await page.getByLabel('Сметка за финансовия резултат').press('Control+Enter');
    await expect(page.getByText(/Годината е приключена със/)).toBeVisible();
    await expect(page.getByRole('link', { name: /статия № 3/ })).toBeVisible();

    // The trial balance: 602 and 703 are closed, 123 has the profit.
    await page.goto('/reports/trial-balance');
    await expect(page.getByRole('row', { name: /^123 / })).toContainText('3 765,44');

    // Open 2027.
    await page.goto('/year-end');
    await page.getByRole('button', { name: 'Открий 2027 г.…' }).press('Enter');
    await page.getByRole('button', { name: 'Открий', exact: true }).press('Enter');
    await expect(page.getByText('2027 г. е открита с 12 месеца.')).toBeVisible();

    await checkThemes(page, context, { 'year-end': '/year-end' });

    // Undo by storno; the year can be closed again.
    await page.getByRole('button', { name: 'Отмени приключването…' }).press('Enter');
    await page.getByRole('button', { name: 'Отмени приключването', exact: true }).press('Enter');
    await expect(page.getByRole('button', { name: 'Приключи годината' })).toBeVisible();
    await expect(page.getByText(/Годината е приключена/)).toHaveCount(0);
  });
});
