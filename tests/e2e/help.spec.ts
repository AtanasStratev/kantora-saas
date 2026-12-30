import AxeBuilder from '@axe-core/playwright';
import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

async function newCompany(page: Page, name: string) {
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill(name);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  await page.locator('body').press('Control+Shift+K');
  await page.keyboard.type(name);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(name);
}

const item = (page: Page, text: string) => page.locator('[cmdk-item]').filter({ hasText: text });

test('first steps, F1 over an unfinished entry, everything found from Ctrl+K', async ({
  page,
  context,
}) => {
  test.setTimeout(240_000);
  const tag = randomBytes(3).toString('hex');
  await newCompany(page, `Помощ ${tag} ООД`);

  await page.goto('/');
  const steps = page.getByRole('region', { name: 'Първи стъпки' });
  await expect(steps).toBeVisible();
  await expect(steps.getByText('Готово')).toHaveCount(0);

  await page.goto('/accounts');
  for (const [code, name] of [
    ['501', 'Каса в евро'],
    ['703', 'Приходи от услуги'],
  ] as const) {
    await page.getByLabel('Код').fill(code);
    await page.getByLabel('Наименование').fill(name);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  }
  await page.goto('/counterparties');
  await page.getByLabel('Наименование').fill('Щъркел Тест ЕООД');
  await page.getByLabel('Наименование').press('Enter');
  await expect(page.getByRole('link', { name: 'Щъркел Тест ЕООД' })).toBeVisible();
  await page.goto('/');
  await expect(steps.getByText('Готово')).toHaveCount(1);

  // F1 from inside a field: the help of this screen, and what was typed stays.
  await page.goto('/journal/new');
  await page.getByLabel('Основание').first().fill('Започната статия');
  await page.getByLabel('Основание').first().press('F1');
  const help = page.getByRole('dialog', { name: 'Нова статия' });
  await expect(help).toContainText('F9 попълва разликата');
  await help.getByRole('button', { name: 'Шаблони на статии' }).press('Enter');
  await expect(page.getByRole('dialog', { name: 'Шаблони на статии' })).toBeVisible();
  await page.keyboard.press('Escape');
  await expect(page.getByRole('dialog')).toHaveCount(0);
  await expect(page.getByLabel('Основание').first()).toHaveValue('Започната статия');

  // Ctrl+K: a counterparty in Latin, an account by its code, a help topic by another word.
  await page.locator('body').press('Control+K');
  await page.keyboard.type('shtarkel');
  await expect(item(page, 'Щъркел Тест ЕООД')).toBeVisible();
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/counterparties\/[0-9a-f-]{36}/);
  await page.locator('body').press('Control+K');
  await page.keyboard.type('703');
  await item(page, '703 Приходи от услуги').click();
  await expect(page.getByRole('heading', { name: /Картон на сметка/ })).toBeVisible();
  await page.locator('body').press('Control+K');
  await page.keyboard.type('загубен телефон');
  await item(page, 'Екип и достъп').click();
  await expect(page.getByRole('dialog', { name: 'Екип и достъп' })).toBeVisible();

  // The window itself in every theme.
  for (let i = 0; i < 4; i++) {
    const theme = (await page.locator('html').getAttribute('data-theme')) ?? 'system';
    const axe = await new AxeBuilder({ page })
      .withTags(['wcag2a', 'wcag2aa', 'wcag22aa'])
      .analyze();
    expect(axe.violations.map((v) => `${theme}: ${v.id}`)).toEqual([]);
    await page.screenshot({ path: `test-results/screens/help-window-${theme}.png` });
    const saved = page.waitForResponse((r) => r.request().method() === 'POST');
    await page.keyboard.press('Alt+T');
    await saved;
  }
  await page.keyboard.press('Escape');

  await checkThemes(page, context, {
    'home-first-steps': '/',
    'help-index': '/help',
    'help-topic': '/help/entry',
  });

  // Another company: nothing of the first one is found.
  await newCompany(page, `Друга ${tag} ООД`);
  await page.locator('body').press('Control+K');
  const answered = page.waitForResponse((r) => r.request().method() === 'POST');
  await page.keyboard.type('shtarkel');
  await answered;
  await expect(page.getByText('Нищо не е намерено')).toBeVisible();
  await expect(item(page, 'Щъркел')).toHaveCount(0);
});
