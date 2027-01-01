import { expect, test, type Page } from '@playwright/test';
import { strFromU8, unzipSync } from 'fflate';
import { randomBytes } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

/** All text of a downloaded .xlsx, as one string. */
async function fileText(page: Page): Promise<string> {
  const href = await page.getByRole('link', { name: 'Excel', exact: true }).getAttribute('href');
  const r = await page.request.get(href ?? '');
  expect(r.status()).toBe(200);
  const files = unzipSync(new Uint8Array(await r.body()));
  return Object.entries(files)
    .filter(([n]) => /sheet1|sharedStrings/.test(n))
    .map(([, b]) => strFromU8(b))
    .join('\n');
}

async function saleOrPurchase(
  page: Page,
  d: { sale?: boolean; who: string; no: string; net: string; account: string },
) {
  await page.goto('/vat/new');
  if (d.sale) await page.getByLabel('Покупка или продажба').selectOption('sale');
  await page.getByLabel('Контрагент').selectOption({ label: d.who });
  await page.getByLabel('Номер на документа').fill(d.no);
  await page.getByLabel('Ред 1, сметка').selectOption({ label: d.account });
  await page.getByLabel('Ред 1, данъчна основа').fill(d.net);
  if (!d.sale) await page.getByLabel('Ред 1, ставка').selectOption({ label: '20 %' });
  await expect(page.getByLabel('Ред 1, ДДС')).not.toHaveValue('');
  await page.getByLabel('Ред 1, ДДС').press('Control+Enter');
  await expect(page.getByText(new RegExp(`${d.no} е осчетоводен`))).toBeVisible();
}

test('find, filter, sort, choose columns and take exactly that as a file', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const company = `Списъци ${randomBytes(3).toString('hex')} ООД`;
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
    ['401', 'Доставчици'],
    ['411', 'Клиенти'],
    ['4531', 'Начислен ДДС за покупките'],
    ['4532', 'Начислен ДДС за продажбите'],
    ['601', 'Разходи за материали'],
    ['703', 'Приходи от услуги'],
  ] as const) {
    await page.getByLabel('Код').fill(code);
    await page.getByLabel('Наименование').fill(name);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
  }
  await page.goto('/vat/settings');
  for (const [label, option] of [
    ['Доставчици (покупки)', '401 Доставчици'],
    ['ДДС за покупките', '4531 Начислен ДДС за покупките'],
    ['Клиенти (продажби)', '411 Клиенти'],
    ['ДДС за продажбите', '4532 Начислен ДДС за продажбите'],
  ] as const) {
    await page.getByLabel(label).selectOption({ label: option });
  }
  await page.getByRole('button', { name: 'Запази', exact: true }).press('Enter');
  await expect(page.getByText('Настройките са запазени.')).toBeVisible();

  await page.goto('/counterparties');
  for (const [name, eik] of [
    ['Щастие ООД', '999900001'],
    ['Алфа ЕООД', '999900002'],
  ] as const) {
    await page.getByLabel('Наименование').fill(name);
    await page.getByLabel('ЕИК').fill(eik);
    await page.getByLabel('Наименование').press('Enter');
    await expect(page.getByRole('link', { name })).toBeVisible();
  }
  const alfa = 'Алфа ЕООД (999900002)';
  const shtastie = 'Щастие ООД (999900001)';
  const buy = '601 Разходи за материали';
  await saleOrPurchase(page, { who: shtastie, no: '0000000010', net: '1234,50', account: buy });
  await saleOrPurchase(page, { who: alfa, no: '0000000009', net: '200', account: buy });
  await saleOrPurchase(page, {
    sale: true,
    who: alfa,
    no: '0000000001',
    net: '300',
    account: '703 Приходи от услуги',
  });

  // "/" goes to the search; Latin letters find Cyrillic; the cursor stays in the field.
  await page.goto('/vat');
  const table = page.getByRole('table', { name: 'Документи по ДДС' });
  const rows = table.locator('tbody tr');
  const search = page.getByRole('searchbox');
  await expect(rows).toHaveCount(3);
  await expect(table.locator('tfoot')).toContainText('Общо покупки (2)');
  await expect(table.locator('tfoot')).toContainText(/1.434,50/);
  await page.locator('body').press('Slash');
  await expect(search).toBeFocused();
  await page.keyboard.type('shtastie');
  await page.keyboard.press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('0000000010');
  await expect(page.getByRole('status')).toHaveText('Намерени 1 от 3 документа');
  await expect(search).toBeFocused();

  // By amount, exactly as it is written on the invoice.
  await search.fill('1 234,50');
  await search.press('Enter');
  await expect(page).toHaveURL(/q=1/);
  await expect(rows).toHaveCount(1);

  // Nothing found, then everything again.
  await search.fill('няма такъв');
  await search.press('Enter');
  await expect(page.getByText('Нищо не е намерено')).toBeVisible();
  await page.getByRole('button', { name: 'Изчисти' }).press('Enter');
  await expect(rows).toHaveCount(3);
  await expect(search).toHaveValue('');

  // A filter that cannot be read shows no rows, and says why.
  await page.getByText('Дата и сума').press('Enter');
  await page.getByLabel('Сума от').fill('абв');
  await page.getByLabel('Сума от').press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'не е разбрана' })).toBeVisible();
  await expect(table).toHaveCount(0);
  await page.getByLabel('Сума от').fill('250');
  await page.getByLabel('Сума до').fill('1000');
  await page.getByLabel('Сума до').press('Enter');
  await expect(rows).toHaveCount(1);
  await expect(rows).toContainText('0000000001');
  await page.getByRole('button', { name: 'Изчисти' }).press('Enter');
  await expect(rows).toHaveCount(3);

  // Sorting, from the keyboard; Back returns the earlier order.
  await table.getByRole('link', { name: 'Основа' }).press('Enter');
  await expect(table.getByRole('columnheader', { name: 'Основа' })).toHaveAttribute(
    'aria-sort',
    'ascending',
  );
  await expect(rows.first()).toContainText('0000000009');
  await table.getByRole('link', { name: 'Основа' }).press('Enter');
  await expect(rows.first()).toContainText('0000000010');
  await page.goBack();
  await expect(rows.first()).toContainText('0000000009');

  // Only the purchases, without one column: the file is the same.
  await page.getByLabel('Вид').selectOption('Покупка');
  await page.getByRole('button', { name: 'Покажи', exact: true }).press('Enter');
  await expect(rows).toHaveCount(2);
  await page.getByRole('button', { name: 'Колони' }).press('Enter');
  const saved = page.waitForResponse((r) => r.request().method() === 'POST');
  await page.getByRole('checkbox', { name: 'Статия' }).press('Space');
  await saved;
  await expect(table.getByRole('columnheader')).toHaveCount(6);
  await page.keyboard.press('Escape');
  await expect(page.getByRole('checkbox', { name: 'Статия' })).toHaveCount(0);
  const file = await fileText(page);
  expect(file).toContain('0000000009');
  expect(file).not.toContain('0000000001');
  expect(file).not.toContain('Статия');
  expect(file).toContain('вид: Покупка');
  expect(file).toContain('1434.5');

  // The choice of columns is remembered for the person, not for the page.
  await page.goto('/vat');
  await expect(table.getByRole('columnheader')).toHaveCount(6);

  // The journal finds an entry by the counterparty and by the document on its lines.
  await page.goto('/journal?q=щастие');
  const entries = page.getByRole('table', { name: 'Статии' }).locator('tbody tr');
  await expect(entries).toHaveCount(1);
  await page.goto('/journal?q=0000000001');
  await expect(entries).toHaveCount(1);

  // Another month is empty; the whole year is one step away, and the search goes with it.
  await page.locator('body').press('Alt+P');
  await page.keyboard.type('март');
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText('март');
  await page.goto('/vat');
  await expect(page.getByText('Няма документи за периода')).toBeVisible();
  await page.getByRole('link', { name: /Покажи цялата/ }).press('Enter');
  await expect(rows).toHaveCount(3);
  await search.fill('алфа');
  await search.press('Enter');
  await expect(rows).toHaveCount(2);
  await expect(page).toHaveURL(/scope=year/);
  expect(await fileText(page)).toContain('алфа');

  await page.goto('/accounts?q=ддс');
  await expect(page.getByRole('table', { name: 'Сметкоплан' }).locator('tbody tr')).toHaveCount(2);

  const pdf = await page.request.get('/export/list/vat?format=pdf&scope=year&min=100');
  expect(pdf.headers()['content-type']).toBe('application/pdf');
  writeFileSync('test-results/lists-vat.pdf', await pdf.body());

  // A list and a format that do not exist.
  expect((await page.request.get('/export/list/users?format=xlsx')).status()).toBe(404);
  expect((await page.request.get('/export/list/vat?format=csv')).status()).toBe(400);
  expect((await page.request.get('/export/list/vat?format=pdf&min=x')).status()).toBe(400);

  await checkThemes(page, context, {
    'lists-vat': '/vat?scope=year&sort=-net&min=100',
    'lists-journal': '/journal?scope=year',
    'lists-counterparties': '/counterparties',
    'lists-accounts': '/accounts',
  });
});
