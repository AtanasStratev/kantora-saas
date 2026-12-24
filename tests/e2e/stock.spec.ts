import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';
import { xlsx } from './xlsx';

test.use({ storageState: OWNER_STATE });

async function addAccount(page: Page, code: string, name: string) {
  await page.getByLabel('Код').fill(code);
  await page.getByLabel('Наименование').fill(name);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
}

test('warehouse: method, import, receipt and FIFO issue with entries, reconciliation (ADR-0056)', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const company = `Склад ${randomBytes(3).toString('hex')} ООД`;
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill(company);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
  await page.locator('body').press('Control+Shift+K');
  await page.keyboard.type(company);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(company);

  await page.goto('/accounts');
  await addAccount(page, '304', 'Стоки');
  await addAccount(page, '401', 'Доставчици');
  await addAccount(page, '702', 'Разходи за продадени стоки');
  await page.goto('/counterparties');
  await page.getByLabel('Наименование').fill('Доставчик ООД');
  await page.getByLabel('Наименование').press('Enter');
  await expect(page.getByRole('cell', { name: 'Доставчик ООД', exact: true })).toBeVisible();

  // g q opens the warehouse.
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator('body').press('g');
  await page.locator('body').press('q');
  await expect(page).toHaveURL(/\/stock$/);
  await expect(page.getByText('Складът още не е започнат')).toBeVisible();

  await page
    .getByRole('navigation', { name: 'Склад' })
    .getByRole('link', { name: 'Артикули и складове' })
    .click();
  await page.getByLabel('FIFO (първа входяща, първа изходяща)').check();
  await page.getByRole('button', { name: 'Запиши метода' }).click();
  await expect(page.getByText('След първото движение не се сменя.')).toBeVisible();

  // Import: a warehouse, two items, the opening stock of one.
  await page
    .getByRole('navigation', { name: 'Склад' })
    .getByRole('link', { name: 'Внос от Excel' })
    .click();
  const upload = page.getByLabel('Файл (.xlsx, до 10 MB)');
  const file = xlsx({
    Складове: [
      ['Код', 'Наименование'],
      ['С1', 'Основен склад'],
    ],
    Артикули: [
      ['Код', 'Наименование', 'Вид запас', 'Мярка', 'Код по КН', 'Сметка'],
      ['A-1', 'Кафе на зърна', 'Стоки', 'KGM', '0', '304'],
      ['B-1', 'Чаши', '30', 'H87', '', '304'],
    ],
    'Начални наличности': [
      ['Склад', 'Артикул', 'Количество', 'Стойност'],
      ['С1', 'A-1', '10', '200,00'],
    ],
  });
  await upload.setInputFiles({
    name: 'sklad.xlsx',
    mimeType: 'application/vnd.openxmlformats-officedocument.spreadsheetml.sheet',
    buffer: file,
  });
  await upload.press('Control+Enter');
  await expect(
    page.getByText('Проверката мина. Нищо не е записано; натиснете „Внеси“.'),
  ).toBeVisible();
  await expect(page.getByText('Артикули: нови 2, вече съществуващи 0')).toBeVisible();
  await upload.press('Control+Enter');
  await expect(page.getByText('Вносът е записан.')).toBeVisible();

  // A receipt with its entry: Дт 304 / Кт 401, the supplier and the invoice on the 401 line.
  await page.goto('/stock/new');
  await expect(page.getByLabel('Вид на движението (код на НАП)')).toBeFocused();
  await page.getByLabel('Кореспондираща сметка').selectOption({ label: '401 Доставчици' });
  await page.getByLabel('Контрагент').selectOption({ label: 'Доставчик ООД' });
  await page.getByLabel('Вид документ').fill('Фактура');
  await page.getByLabel('Номер на документа').fill('0000000017');
  await page.getByLabel('Ред 1: артикул').selectOption({ label: 'A-1 Кафе на зърна' });
  await page.getByLabel('Ред 1: количество').fill('10');
  await page.getByLabel('Ред 1: стойност').fill('300,00');
  await page.keyboard.press('Alt+N');
  await expect(page.getByLabel('Ред 2: артикул')).toBeFocused();
  await page.getByLabel('Ред 2: артикул').selectOption({ label: 'B-1 Чаши' });
  await page.getByLabel('Ред 2: количество').fill('100');
  await page.getByLabel('Ред 2: стойност').fill('25');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText('Движението е осчетоводено.')).toBeVisible();
  await expect(page.getByRole('row', { name: /Общо/ })).toContainText('325,00');

  // A sale: 15 kg by FIFO = 10 × 20,00 + 5 × 30,00 = 350,00, posted Дт 702 / Кт 304.
  await page.getByRole('link', { name: 'Ново движение' }).click();
  await page.getByLabel('Вид на движението (код на НАП)').selectOption('30');
  await expect(page.getByLabel('Ред 1: стойност')).toHaveCount(0);
  await page
    .getByLabel('Кореспондираща сметка')
    .selectOption({ label: '702 Разходи за продадени стоки' });
  await page.getByLabel('Ред 1: артикул').selectOption({ label: 'A-1 Кафе на зърна' });
  await page.getByLabel('Ред 1: количество').fill('25');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText(/Ред 1: Наличността към .* е 20, а се изписват 25\./)).toBeVisible();
  await page.getByLabel('Ред 1: количество').fill('15');
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText('Движението е осчетоводено.')).toBeVisible();
  await expect(page.getByRole('row', { name: /Общо/ })).toContainText('350,00');

  // Balances: coffee 5 kg = 150,00. The ledger has the receipt and the issue (325 − 350);
  // the imported opening stock (200,00) is not posted, so the reconciliation shows it.
  await page.goto('/stock/balances');
  await expect(page.getByRole('row', { name: /A-1 Кафе на зърна/ })).toContainText('150,00');
  const rec = page.getByRole('row', { name: /304 Стоки/ });
  await expect(rec).toContainText('175,00');
  await expect(rec).toContainText('-25,00');
  await expect(rec).toContainText('200,00');
  await expect(rec).toContainText('разлика');

  await page.goto('/stock');
  await expect(page.getByRole('table', { name: 'Складови движения' }).getByRole('row')).toHaveCount(
    4,
  );

  await checkThemes(page, context, {
    'stock-movements': '/stock',
    'stock-balances': '/stock/balances',
    'stock-items': '/stock/items',
    'stock-new': '/stock/new',
  });
});
