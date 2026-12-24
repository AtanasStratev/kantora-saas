import { expect, test } from '@playwright/test';
import { unzipSync } from 'fflate';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Account codes and the counterparty are illustrative test data. The VAT rate is the one
// stored from ЗДДС чл. 66, ал. 1 (migration 20261129100000, source in docs/legal/vat).
test.describe('VAT documents, keyboard first', () => {
  test('settings, a purchase and a sale, the two ledgers, three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `ДДС ${randomBytes(3).toString('hex')} ООД`;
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
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }

    // g v → the documents of the period; the settings choose the accounts.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('body').press('g');
    await page.locator('body').press('v');
    await expect(page).toHaveURL('/vat');
    await expect(page.getByText('Няма документи за периода')).toBeVisible();
    await page.getByRole('link', { name: 'Настройки на ДДС' }).click();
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
    await page.reload();
    await expect(page.getByLabel('Доставчици (покупки)')).toHaveValue(/.+/);

    // A counterparty for the invoice (fictitious test data).
    await page.goto('/counterparties');
    await page.getByLabel('Наименование').fill('Доставчик А');
    await page.getByLabel('ЕИК').fill('000000000');
    await page.getByLabel('Наименование').press('Enter');
    await expect(page.getByRole('link', { name: 'Доставчик А' })).toBeVisible();

    // A purchase invoice at the standard rate (ЗДДС чл. 66, ал. 1, from legal_parameter).
    await page.goto('/vat/new');
    await expect(page.getByLabel('Покупка или продажба')).toBeFocused();
    await expect(
      page.getByRole('alert').filter({ hasText: 'Няма въведени ставки на ДДС' }),
    ).toHaveCount(0);
    await page.getByLabel('Контрагент').selectOption({ label: 'Доставчик А (000000000)' });
    await page.getByLabel('Номер на документа').fill('0000000123');
    await page.getByLabel('Ред 1, сметка').selectOption({ label: '601 Разходи за материали' });
    await page.getByLabel('Ред 1, данъчна основа').fill('100');
    await page.getByLabel('Ред 1, данъчна основа').press('Tab');
    await expect(page.getByLabel('Ред 1, данъчна основа')).toHaveValue('100,00');
    await page.getByLabel('Ред 1, ставка').selectOption({ label: '20 %' });
    await expect(page.getByLabel('Ред 1, ДДС')).toHaveValue('20,00');
    await expect(page.getByTestId('vat-gross')).toHaveText('120,00');
    await page.getByLabel('Ред 1, ДДС').press('Control+Enter');
    await expect(
      page.getByText(/Фактура № 0000000123 е осчетоводен\(а\): статия № 1\./),
    ).toBeVisible();

    await page.goto('/vat');
    const row = page.getByRole('row', { name: /Фактура № 0000000123/ });
    await expect(row).toContainText('Доставчик А');
    await expect(row).toContainText('100,00');
    await expect(row).toContainText('20,00');

    // A sale: one line at 20 %, one exempt (no rate, no VAT).
    await page.goto('/vat/new');
    await page.getByLabel('Покупка или продажба').selectOption('sale');
    await page.getByLabel('Контрагент').selectOption({ label: 'Доставчик А (000000000)' });
    await page.getByLabel('Номер на документа').fill('0000000001');
    await page.getByLabel('Ред 1, сметка').selectOption({ label: '703 Приходи от услуги' });
    await page.getByLabel('Ред 1, данъчна основа').fill('200');
    await expect(page.getByLabel('Ред 1, вид облагане')).toHaveValue('domestic_20');
    await expect(page.getByLabel('Ред 1, ДДС')).toHaveValue('40,00');
    await page.getByLabel('Ред 1, ДДС').press('Enter'); // a new line
    await page.getByLabel('Ред 2, сметка').selectOption({ label: '703 Приходи от услуги' });
    await page.getByLabel('Ред 2, данъчна основа').fill('50');
    await page.getByLabel('Ред 2, вид облагане').selectOption('exempt');
    await expect(page.getByLabel('Ред 2, ставка')).toBeDisabled();
    await expect(page.getByLabel('Ред 2, ДДС')).toHaveValue('0,00');
    await page.getByLabel('Ред 2, ДДС').press('Control+Enter');
    await expect(page.getByText(/Фактура № 0000000001 е осчетоводен\(а\)/)).toBeVisible();

    // The ledgers (ППЗДДС приложение № 12).
    await page.goto('/vat/ledger?book=sales');
    await expect(page.getByTestId('led-02-10')).toHaveText('200,00'); // the exempt is not in 02-10
    await expect(page.getByTestId('led-02-20')).toHaveText('40,00');
    await expect(page.getByTestId('led-02-19')).toHaveText('50,00');
    await page.getByRole('link', { name: 'Дневник за покупките' }).click();
    await expect(page.getByTestId('led-03-31')).toHaveText('100,00');
    await expect(page.getByTestId('led-03-41')).toHaveText('20,00');
    const xlsx = await page.request.get(
      (await page.getByRole('link', { name: 'Excel', exact: true }).getAttribute('href')) ?? '',
    );
    expect(xlsx.headers()['content-type']).toContain('spreadsheetml');

    // The return: cells from the ledgers; no files while the company has no VAT number.
    await page.goto('/vat');
    await page.getByRole('link', { name: 'Справка-декларация' }).click();
    await expect(page).toHaveURL('/vat/return');
    await expect(page.getByTestId('cell-01-01')).toHaveText('200,00');
    await expect(page.getByTestId('cell-01-20')).toHaveText('40,00');
    await expect(page.getByTestId('cell-01-19')).toHaveText('50,00');
    await expect(page.getByTestId('cell-01-41')).toHaveText('20,00');
    await expect(page.getByTestId('cell-01-50')).toHaveText('20,00'); // 40 − 20 payable
    await expect(page.getByText('Фирмата няма ДДС номер')).toBeVisible();
    const download = page.getByRole('button', { name: 'Изтегли файловете за НАП' });
    await expect(download).toBeDisabled();

    // The company's VAT number (fictitious test value) in the VAT settings.
    await page.goto('/vat/settings');
    await page.getByLabel('ДДС номер на фирмата').fill('bg 000000000');
    await page.getByLabel('ДДС номер на фирмата').press('Enter');
    await expect(page.getByText('ДДС номерът е запазен.')).toBeVisible();
    await page.reload();
    await expect(page.getByLabel('ДДС номер на фирмата')).toHaveValue('BG000000000');

    await page.goto('/vat/return');
    await expect(page.getByText(/^Преди файловете/)).toHaveCount(0);
    await page.getByLabel(/01-33/).fill('2');
    await page.getByLabel(/01-33/).press('Enter'); // Изчисли
    await expect(page.getByText(/Коефициентът/).first()).toBeVisible();
    await expect(download).toBeDisabled();
    await page.getByLabel(/01-33/).fill('0');
    await page.getByLabel(/01-33/).press('Enter');
    await expect(download).toBeEnabled();
    const file = page.waitForEvent('download');
    await download.press('Enter');
    const zip = await file;
    expect(zip.suggestedFilename()).toMatch(/^DDS-BG000000000-\d{6}\.zip$/);
    await expect(
      page.getByRole('status').filter({ hasText: 'Файловете са изтеглени' }),
    ).toBeVisible();
    const files = unzipSync(await readFile(await zip.path()));
    expect(Object.keys(files).sort()).toEqual(['DEKLAR.TXT', 'POKUPKI.TXT', 'PRODAGBI.TXT']);
    // windows-1251, one record each; lengths from ППЗДДС приложение № 12.
    expect(files['DEKLAR.TXT']).toHaveLength(151 + 29 * 15 + 4);
    expect(files['PRODAGBI.TXT']).toHaveLength(167 + 17 * 15 + 2);
    expect(files['POKUPKI.TXT']).toHaveLength(167 + 7 * 15 + 2);
    expect(new TextDecoder('windows-1251').decode(files['DEKLAR.TXT']).slice(15, 65).trim()).toBe(
      company,
    );

    // VIES: a supply of goods to a customer in Germany (fictitious VAT number).
    await page.goto('/counterparties');
    await page.getByLabel('Наименование').fill('Kunde GmbH');
    await page.getByLabel('ДДС номер').fill('DE000000001');
    await page.getByLabel('Наименование').press('Enter');
    await expect(page.getByRole('link', { name: 'Kunde GmbH' })).toBeVisible();
    await page.goto('/vat/new');
    await page.getByLabel('Покупка или продажба').selectOption('sale');
    await page.getByLabel('Контрагент').selectOption({ label: 'Kunde GmbH' });
    await page.getByLabel('Номер на документа').fill('0000000002');
    await page.getByLabel('Ред 1, сметка').selectOption({ label: '703 Приходи от услуги' });
    await page.getByLabel('Ред 1, данъчна основа').fill('500');
    await page.getByLabel('Ред 1, вид облагане').selectOption('zero_icd');
    await expect(page.getByLabel('Ред 1, ДДС')).toHaveValue('0,00');
    await page.getByLabel('Ред 1, ДДС').press('Control+Enter');
    await expect(page.getByText(/Фактура № 0000000002 е осчетоводен\(а\)/)).toBeVisible();

    await page.goto('/vat');
    await page.getByRole('link', { name: 'VIES-декларация' }).click();
    await expect(page).toHaveURL('/vat/vies');
    const viesRow = page.getByRole('row', { name: /DE000000001/ });
    await expect(viesRow).toContainText('Kunde GmbH');
    await expect(viesRow).toContainText('500,00');
    await expect(page.getByTestId('vies-total')).toHaveText('500,00');
    await expect(page.getByText(/адреса за кореспонденция на фирмата/)).toBeVisible();
    await page.getByLabel('Адрес за кореспонденция на фирмата').fill('гр. София, ул. Тестова 1');
    await page.getByLabel('Трите имена на подаващия').fill('Иван Иванов Иванов');
    await page.getByLabel('Град (адрес на подаващия)').fill('София');
    await page.getByLabel('Пощенски код').fill('1000');
    await page.getByLabel('Адрес на подаващия (кв., ж.к., ул., №)').fill('ул. Тестова 1');
    await page.getByLabel('Качество на подаващия').selectOption('R');
    await page.getByLabel('Пощенски код').press('Enter');
    await expect(page.getByText('Данните са запазени.')).toBeVisible();
    await page.reload();
    await expect(page.getByText(/^Преди файла/)).toHaveCount(0);
    await expect(page.getByLabel('Качество на подаващия')).toHaveValue('R');

    // The ЕГН is typed for this file only (fictitious value) and cleared afterwards.
    const viesFile = page.waitForEvent('download');
    await page.getByLabel('ЕГН/ЛНЧ/служебен номер на подаващия').fill('0000000000');
    await page.getByLabel('ЕГН/ЛНЧ/служебен номер на подаващия').press('Enter');
    const vies = await viesFile;
    expect(vies.suggestedFilename()).toBe('VIES.TXT');
    await expect(page.getByLabel('ЕГН/ЛНЧ/служебен номер на подаващия')).toHaveValue('');
    const viesText = new TextDecoder('windows-1251').decode(await readFile(await vies.path()));
    const viesLines = viesText.split('\r\n');
    expect(viesLines.map((l) => l.slice(0, 3))).toEqual(['VHR', 'VDR', 'VTR', 'TTR', 'VIR']);
    expect(viesLines[0]).toMatch(/^VHR\d{2}\/\d{4} {4}1$/);
    expect(viesLines[4]).toContain('DE000000001');
    await page.reload();
    await expect(page.locator('body')).not.toContainText('0000000000');

    // VIES check of the customer's VAT number (the app's stand-in for VIES in tests).
    await page.goto('/counterparties');
    await page.getByRole('link', { name: 'Kunde GmbH' }).click();
    await expect(page).toHaveURL(/\/counterparties\/[0-9a-f-]{36}$/);
    const counterpartyUrl = new URL(page.url()).pathname;
    await expect(page.getByText('не е проверяван')).toBeVisible();
    await page.getByRole('button', { name: 'Провери във VIES' }).press('Enter');
    await expect(
      page.getByRole('status').filter({ hasText: 'DE000000001 е валиден във VIES.' }),
    ).toBeVisible();
    await expect(page.getByTestId('vies-last')).toContainText('валиден');
    const check = page.getByRole('table', { name: 'Проверки във VIES' });
    await expect(check).toContainText('TEST000000001'); // the consultation number
    await expect(check).toContainText('ТЕСТОВ КОНТРАГЕНТ');

    // Reconciliation of the ledgers with the VAT accounts chosen in the settings.
    await page.goto('/vat');
    await page.getByRole('link', { name: 'Равняване', exact: true }).click();
    await expect(page).toHaveURL('/vat/reconciliation');
    await expect(page.getByTestId('rec-sales-ledger')).toHaveText('40,00');
    await expect(page.getByTestId('rec-sales-account')).toHaveText('40,00');
    await expect(page.getByTestId('rec-sales-status')).toHaveText('Дневникът и сметката съвпадат.');
    await expect(page.getByTestId('rec-purchases-account')).toHaveText('20,00');
    await expect(page.getByTestId('rec-purchases-status')).toHaveText(
      'Дневникът и сметката съвпадат.',
    );

    await checkThemes(page, context, {
      'vat-list': '/vat',
      'vat-settings': '/vat/settings',
      'vat-new': '/vat/new',
      'vat-ledger-sales': '/vat/ledger?book=sales',
      'vat-ledger-purchases': '/vat/ledger?book=purchases',
      'vat-return': '/vat/return',
      'vat-vies': '/vat/vies',
      'vat-reconciliation': '/vat/reconciliation',
      'counterparty-vies': counterpartyUrl,
    });
  });
});
