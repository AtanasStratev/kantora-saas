import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Names and amounts are fictitious test data (ADR-0065, ADR-0066).
test('quantities by account and the audit log, keyboard first, three themes', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const company = `Количества ${randomBytes(3).toString('hex')} ООД`;
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill(company);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
  await page.locator('body').press('Control+Shift+K');
  await page.keyboard.type(company);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(company);

  // A unit with the new account, and one on an account that exists.
  await page.goto('/accounts');
  await page.getByLabel('Код').fill('302');
  await page.getByLabel('Наименование').fill('Материали');
  await page.getByLabel('Мярка (само ако води и количества)').fill('кг');
  await page.keyboard.press('Enter');
  const unit = page.getByLabel('Мярка за количествата по сметка 302');
  await expect(unit).toHaveValue('кг');
  await page.getByLabel('Код').fill('501');
  await page.getByLabel('Наименование').fill('Каса');
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: 'Каса', exact: true })).toBeVisible();

  // Entry by keyboard: Enter stops at the quantity of 302 and skips it for 501.
  await page.goto('/journal/new');
  const first = page.getByLabel('Ред 1, сметка');
  await first.fill('302');
  await first.press('Enter');
  const qty = page.getByLabel('Ред 1, количество в кг');
  await expect(qty).toBeFocused();
  await page.keyboard.press('Enter');
  await page.keyboard.type('250');
  await expect(page.getByText(/Без количество: ред 1/)).toBeVisible();
  await qty.fill('1250,5');
  await qty.press('Enter');
  await expect(page.getByText(/Без количество/)).toHaveCount(0);
  const second = page.getByLabel('Ред 2, сметка');
  await second.fill('501');
  await second.press('Enter');
  await expect(page.getByLabel('Ред 2, дебит')).toBeFocused();
  await page.getByLabel('Ред 2, кредит').fill('250');
  await page.screenshot({ path: 'test-results/screens/quantity-form-light.png', fullPage: true });
  await page.getByLabel('Ред 2, кредит').press('Control+Enter');
  await expect(page.getByText(/Статия № 1 от .* е осчетоводена/)).toBeVisible();

  // The unit does not change any more, and the screen says why.
  await page.goto('/accounts');
  await unit.fill('л');
  await unit.press('Enter');
  await expect(page.getByText(/мярката не се променя/)).toBeVisible();
  await expect(unit).toHaveValue('кг');

  await page.goto('/reports/analytic');
  await page.getByRole('link', { name: '302 Материали' }).press('Enter');
  await expect(page.getByTestId('an-total-closing')).toContainText(/1\s250,5 кг/);
  await expect(page.getByText(/Равнява се/)).toBeVisible();
  const report = page.url();
  for (const [name, magic] of [
    ['Excel', 'PK'],
    ['PDF', '%PDF'],
  ] as const) {
    const link = page.getByRole('link', { name, exact: true });
    const res = await page.request.get((await link.getAttribute('href')) ?? '');
    expect(res.status(), name).toBe(200);
    expect((await res.body()).subarray(0, magic.length).toString()).toBe(magic);
  }

  // The history of the entry from its own page.
  await page.goto('/journal');
  await page.getByRole('link', { name: '1', exact: true }).first().press('Enter');
  await expect(page.getByRole('cell', { name: /1\s250,5 кг/ })).toBeVisible();
  const entry = page.url();
  await page.getByRole('link', { name: 'История на статията' }).press('Enter');
  const log = page.getByRole('table', { name: 'Одитен журнал' });
  await expect(log).toContainText('чернова → осчетоводен');
  await expect(log).toContainText(company);
  const history = page.url();

  // The whole log, by company and kind; the rows of entries only when asked for.
  await page.goto('/audit');
  await page.getByLabel('Фирма', { exact: true }).selectOption({ label: company });
  await page.getByRole('button', { name: 'Покажи', exact: true }).press('Enter');
  await expect(page).toHaveURL(/company=/);
  await expect(log.getByText('Статия, ред')).toHaveCount(0);
  await page.getByRole('link', { name: 'Покажи ги' }).press('Enter');
  await expect(log.getByText('Статия, ред').first()).toBeVisible();
  const summary = log.locator('summary').first();
  await summary.press('Enter');
  await expect(log.locator('details[open]')).toHaveCount(1);
  const list = page.url();
  // A made-up filter is ignored, not an error.
  await page.goto('/audit?table=x&before=abc&from=1');
  await expect(log).toBeVisible();

  await page.goto('/journal/new');
  await checkThemes(page, context, {
    'audit-list': list,
    'audit-history': history,
    'quantity-report': report,
    'quantity-entry': entry,
    'quantity-accounts': '/accounts',
  });
});
