import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Accounts, counterparty and document numbers are illustrative test data.
test.describe('Import and sales without an invoice (ADR-0079)', () => {
  test('a customs document, a report of sales, the ledgers, the files and a mistake', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Внос ${randomBytes(3).toString('hex')} ООД`;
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
      ['304', 'Стоки'],
      ['401', 'Доставчици'],
      ['411', 'Клиенти'],
      ['4531', 'Начислен ДДС за покупките'],
      ['4532', 'Начислен ДДС за продажбите'],
      ['458', 'Разчети с митници'],
      ['501', 'Каса'],
      ['702', 'Приходи от продажба на стоки'],
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }
    const supplier = page.getByRole('row', { name: /^401 / });
    const saved = page.waitForResponse((r) => r.request().method() === 'POST');
    await supplier.getByLabel('контрагент').press('Space');
    await saved;
    await page.reload();
    await expect(supplier.getByLabel('контрагент')).toBeChecked();
    await page.goto('/vat/settings');
    await page.getByLabel('Доставчици (покупки)').selectOption({ label: '401 Доставчици' });
    await page
      .getByLabel('ДДС за покупките')
      .selectOption({ label: '4531 Начислен ДДС за покупките' });
    await page.getByLabel('Клиенти (продажби)').selectOption({ label: '411 Клиенти' });
    await page
      .getByLabel('ДДС за продажбите')
      .selectOption({ label: '4532 Начислен ДДС за продажбите' });
    await page.getByRole('button', { name: 'Запази', exact: true }).press('Enter');
    await expect(page.getByText('Настройките са запазени.')).toBeVisible();
    await page.getByLabel('ДДС номер на фирмата').fill('BG999900078');
    await page.getByLabel('ДДС номер на фирмата').press('Enter');
    await expect(page.getByText('ДДС номерът е запазен.')).toBeVisible();

    await page.goto('/counterparties');
    await page.getByLabel('Наименование').fill('Supplier Inc');
    await page.getByLabel('Държава').fill('US');
    await page.getByLabel('Наименование').press('Enter');
    await expect(page.getByRole('row', { name: /Supplier Inc/ })).toContainText('US');

    // The customs document: a line with credit and one without, keyboard only.
    await page.goto('/vat/new');
    await page.getByLabel('Вид документ').selectOption('customs');
    await page.getByLabel('Доставчик на стоките').selectOption({ label: 'Supplier Inc' });
    await page
      .getByLabel('ДДС се дължи на митниците по сметка')
      .selectOption({ label: '458 Разчети с митници' });
    // The accounts kept by counterparty are not offered, and the goods' invoice is explained.
    await expect(
      page.getByLabel('ДДС се дължи на митниците по сметка').locator('option', { hasText: '401' }),
    ).toHaveCount(0);
    await expect(page.getByText('Осчетоводява се само данъкът.')).toBeVisible();
    await page.getByLabel('Номер на документа').fill('26BG 001');
    await expect(page.getByLabel('Ред 1, сметка')).toBeDisabled();
    await page.getByLabel('Ред 1, данъчна основа').fill('1000');
    await expect(page.getByLabel('Ред 1, ДДС')).toHaveValue('200,00');
    await page.getByLabel('Ред 1, ДДС').fill('200,03');
    await page.getByLabel('Ред 1, ДДС').press('Enter');
    await page.getByLabel('Ред 2, вид облагане').selectOption('no_credit');
    await page.getByLabel('Ред 2, сметка').selectOption({ label: '304 Стоки' });
    await page.getByLabel('Ред 2, данъчна основа').fill('100');
    await expect(page.getByTestId('vat-gross')).toHaveText('220,03');
    await page.screenshot({ path: 'test-results/screens/vat-import-filled.png', fullPage: true });
    await page.getByLabel('Ред 2, ДДС').press('Control+Enter');
    await expect(page.getByText(/Номерът на митническия документ е до 20 знака/)).toBeVisible();
    await page.getByLabel('Номер на документа').fill('26BG001000123456R7');
    await page.getByLabel('Ред 2, ДДС').press('Control+Enter');
    await expect(
      page.getByText(/Митнически документ № 26BG001000123456R7 е осчетоводен/),
    ).toBeVisible();

    // The report: the turnover with VAT; the tax corrected by hand keeps the turnover.
    await page.goto('/vat/new');
    await page.getByLabel('Покупка или продажба').selectOption('sale');
    await page.getByLabel('Вид документ').selectOption('sales_report');
    await expect(page.getByLabel('Контрагент')).toHaveCount(0);
    await expect(page.getByLabel('Номер на отчета')).toHaveValue('1');
    await page.getByLabel('Оборотът е постъпил по сметка').selectOption({ label: '501 Каса' });
    await page
      .getByLabel('Ред 1, сметка')
      .selectOption({ label: '702 Приходи от продажба на стоки' });
    await page.getByLabel('Ред 1, оборот с ДДС').fill('600');
    await expect(page.getByLabel('Ред 1, данъчна основа')).toHaveValue('500,00');
    await expect(page.getByLabel('Ред 1, ДДС')).toHaveValue('100,00');
    await page.getByLabel('Ред 1, ДДС').fill('99,98');
    await expect(page.getByLabel('Ред 1, данъчна основа')).toHaveValue('500,02');
    await page.getByLabel('Ред 1, описание').fill('Оборот 20 %');
    await expect(page.getByLabel('Ред 1, ДДС')).toHaveValue('99,98');
    await page.getByLabel('Ред 1, ДДС').press('Enter');
    await page
      .getByLabel('Ред 2, сметка')
      .selectOption({ label: '702 Приходи от продажба на стоки' });
    await page.getByLabel('Ред 2, вид облагане').selectOption('domestic_9');
    await page.getByLabel('Ред 2, оборот с ДДС').fill('109');
    await expect(page.getByLabel('Ред 2, ДДС')).toHaveValue('9,00');
    await expect(page.getByTestId('vat-gross')).toHaveText('709,00');
    await page.screenshot({
      path: 'test-results/screens/vat-report-filled.png',
      fullPage: true,
    });
    await page.getByLabel('Ред 2, ДДС').press('Control+Enter');
    await expect(page.getByText(/Отчет за продажбите № 1 е осчетоводен/)).toBeVisible();
    await expect(page.getByLabel('Номер на отчета')).toHaveValue('2');

    // Both are in the list and in their ledger; the ledgers equal the VAT accounts.
    await page.goto('/vat');
    await expect(page.getByRole('row', { name: /Митнически документ/ })).toContainText('220,03');
    await expect(page.getByRole('row', { name: /Отчет за продажбите/ })).toContainText('108,98');
    await page.goto('/vat/ledger?book=purchases');
    await expect(page.getByRole('row', { name: /26BG001000123456R7/ })).toContainText('07');
    await page.goto('/vat/ledger?book=sales');
    await expect(page.getByTestId('led-02-20')).toHaveText('108,98');
    await page.goto('/vat/reconciliation');
    for (const side of ['sales', 'purchases']) {
      await expect(page.getByTestId(`rec-${side}-status`)).toHaveText(
        'Дневникът и сметката съвпадат.',
      );
    }

    // The files of the return carry both codes.
    await page.goto('/vat/return');
    await page.getByLabel(/Лице, подаващо данните/).fill('Иван Тестов');
    const zip = page.waitForEvent('download');
    await page.getByRole('button', { name: 'Изтегли файловете за НАП' }).press('Enter');
    const files = unzipSync(await readFile(await (await zip).path()));
    const text = (n: string) => new TextDecoder('windows-1251').decode(files[n]);
    expect(text('POKUPKI.TXT').slice(40, 62)).toBe('0726BG001000123456R7  ');
    expect(text('PRODAGBI.TXT').slice(40, 43)).toBe('811');

    // The customs document was wrong: out of the ledger, with the reversal of its entry.
    await page.goto('/vat');
    await page.getByRole('link', { name: /Митнически документ/ }).click();
    await expect(page).toHaveURL(/\/vat\/document\/[0-9a-f-]{36}$/);
    const documentUrl = new URL(page.url()).pathname;
    await expect(page.getByText('458 Разчети с митници')).toBeVisible();
    await page.getByRole('button', { name: 'Въведен е по погрешка' }).press('Enter');
    await expect(page.getByLabel('Какво е сгрешено')).toBeFocused();
    await page.getByLabel('Какво е сгрешено').fill('Грешна основа');
    await page.getByLabel('Какво е сгрешено').press('Enter');
    await expect(page.getByText(/Извън дневника от .*Грешна основа/)).toBeVisible();
    await expect(page.getByText('(сторно)')).toBeVisible();
    await page.goto('/vat/ledger?book=purchases');
    await expect(page.getByText('Няма документи в дневника за месеца')).toBeVisible();

    await checkThemes(page, context, {
      'vat-import-list': '/vat',
      'vat-import-document': documentUrl,
      'vat-import-new': '/vat/new?kind=customs',
      'vat-import-report': '/vat/new?kind=sales_report',
      'vat-import-ledger': '/vat/ledger?book=sales',
    });
  });
});
