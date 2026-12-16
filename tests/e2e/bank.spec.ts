import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { encodeCp1251 } from '../../packages/domain/src/cp1251';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// A fictitious IBAN with valid check digits (ISO 13616); the account code is test data.
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};

test.describe('bank accounts, keyboard first', () => {
  test('add an account with an encrypted IBAN; a duplicate is refused; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Банка ${randomBytes(3).toString('hex')} ООД`;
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
      ['503', 'Разплащателна сметка в евро'],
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

    // A sale invoice to match later: 1 000,42 + 20 % = 1 200,50 (fictitious).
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
    await page.goto('/counterparties');
    await page.getByLabel('Наименование').fill('Клиент ООД');
    await page.getByLabel('Наименование').press('Enter');
    await expect(page.getByRole('cell', { name: 'Клиент ООД', exact: true })).toBeVisible();
    await page.goto('/vat/new');
    await page.getByLabel('Покупка или продажба').selectOption('sale');
    await page.getByLabel('Контрагент').selectOption({ label: 'Клиент ООД' });
    await page.getByLabel('Номер на документа').fill('0000000123');
    await page.getByLabel('Ред 1, сметка').selectOption({ label: '703 Приходи от услуги' });
    await page.getByLabel('Ред 1, данъчна основа').fill('1000,42');
    await expect(page.getByLabel('Ред 1, ДДС')).toHaveValue('200,08');
    await page.getByLabel('Ред 1, ДДС').press('Control+Enter');
    await expect(
      page.getByText(/Фактура № 0000000123 е осчетоводен\(а\): статия № 1\./),
    ).toBeVisible();

    // g b → bank accounts.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('body').press('g');
    await page.locator('body').press('b');
    await expect(page).toHaveURL('/bank');
    await expect(page.getByText('Няма въведени банкови сметки')).toBeVisible();
    const value = iban('TEST00000000000001');
    await page.getByLabel('Наименование').fill('Разплащателна');
    await page.getByLabel('Банка', { exact: true }).fill('Тест банка');
    await page.getByLabel('IBAN').fill(value.toLowerCase());
    await page.getByLabel('Сметка от сметкоплана').selectOption({
      label: '503 Разплащателна сметка в евро',
    });
    await page.getByLabel('Наименование').press('Enter');
    const row = page.getByRole('row', { name: /Разплащателна Тест банка/ });
    await expect(row).toContainText(value.replace(/(.{4})/g, '$1 ').trim());
    await expect(row).toContainText('EUR');

    // The same IBAN again, and a wrong check digit.
    await page.getByLabel('Наименование').fill('Втора');
    await page.getByLabel('IBAN').fill(value);
    await page.getByLabel('Сметка от сметкоплана').selectOption({
      label: '503 Разплащателна сметка в евро',
    });
    await page.getByLabel('Наименование').press('Enter');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Тази банкова сметка вече е въведена.' }),
    ).toBeVisible();
    await page.getByLabel('IBAN').fill('BG00TEST00000000000001');
    await page.getByLabel('Наименование').press('Enter');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Грешна контролна сума на IBAN.' }),
    ).toBeVisible();

    // A statement in CSV, windows-1251 as Bulgarian banks often export (fictitious data).
    const y = new Date().getFullYear();
    const csv = [
      'Дата;Дебит;Кредит;Контрагент;IBAN;Основание;Референция',
      `01.12.${y};;1 000,00;Клиент ООД;${iban('TEST00000000000099')};Плащане по фактура 0000000123;REF-1`,
      `02.12.${y};300,00;;Доставчик ЕООД;;Наем за декември;REF-2`,
      `03.12.${y};;200,50;Клиент ООД;${iban('TEST00000000000099')};Остатък;REF-3`,
    ].join('\r\n');
    const upload = {
      name: 'izvlechenie.csv',
      mimeType: 'text/csv',
      buffer: Buffer.from(encodeCp1251(csv)),
    };
    await page.getByRole('link', { name: 'Внос на извлечение' }).click();
    await expect(page).toHaveURL('/bank/import');
    await page.getByLabel('Файл (.csv, .xlsx или CAMT.053 .xml)').setInputFiles(upload);
    await page.getByRole('button', { name: 'Прочети файла' }).press('Enter');
    await expect(page.getByRole('table', { name: 'Първите редове на файла' })).toContainText(
      'Клиент ООД',
    );
    await page.getByLabel('Дебит (плащания)').selectOption({ label: 'B: Дебит' });
    await page.getByLabel('Кредит (постъпления)').selectOption({ label: 'C: Кредит' });
    await page.getByLabel('Контрагент', { exact: true }).selectOption({ label: 'D: Контрагент' });
    await page.getByLabel('IBAN на контрагента').selectOption({ label: 'E: IBAN' });
    await page.getByLabel('Основание').selectOption({ label: 'F: Основание' });
    await page.getByLabel('Референция на банката').selectOption({ label: 'G: Референция' });
    await page.getByRole('button', { name: 'Преглед' }).press('Enter');
    await expect(page.getByText('Ще бъдат внесени 3 реда.')).toBeVisible();
    const preview = page.getByRole('table', { name: 'Редове за внос' });
    await expect(preview).toContainText(/1\s000,00/);
    await expect(preview).toContainText('300,00');
    await page.getByRole('button', { name: 'Внеси' }).press('Enter');
    await expect(page.getByText('Извлечението е внесено.')).toBeVisible();
    const importUrl = '/bank/import';

    // The same file again: refused, and the mapping was remembered.
    await page.goto(importUrl);
    await page.getByLabel('Файл (.csv, .xlsx или CAMT.053 .xml)').setInputFiles(upload);
    await page.getByRole('button', { name: 'Прочети файла' }).press('Enter');
    await expect(page.getByLabel('Референция на банката')).toHaveValue('6');
    await page.getByRole('button', { name: 'Преглед' }).press('Enter');
    await expect(
      page.getByRole('alert').filter({ hasText: 'Този файл вече е внесен' }),
    ).toBeVisible();

    await page.goto('/bank');
    await page.getByRole('link', { name: 'izvlechenie.csv' }).click();
    await expect(page).toHaveURL(/\/bank\/statements\/[0-9a-f-]{36}$/);
    const statementUrl = new URL(page.url()).pathname;
    const lines = page.getByRole('table', { name: 'Редове на извлечението' });
    await expect(lines).toContainText('Плащане по фактура 0000000123');
    await expect(lines).toContainText('за разнасяне');

    // Разнасяне: the part payment is suggested by the invoice number; Enter confirms it.
    await page.getByRole('link', { name: 'Разнасяне', exact: true }).press('Enter');
    await expect(page.getByRole('heading', { name: 'Разнасяне на ред 1' })).toBeVisible();
    const firstLine = new URL(page.url()).pathname;
    const best = page
      .getByRole('list', { name: 'Предложения за разнасяне' })
      .getByRole('button')
      .first();
    await expect(best).toBeFocused();
    await expect(best).toContainText('№ 0000000123');
    await expect(best).toContainText('частично плащане');
    await page.keyboard.press('Enter');

    // The next line (rent, no open document) goes to an account; Ctrl+Enter posts it.
    await expect(page.getByRole('heading', { name: 'Разнасяне на ред 2' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('статия № 2');
    await expect(page.getByText('Няма предложение.')).toBeVisible();
    await page
      .getByLabel('Сметка', { exact: true })
      .selectOption({ label: '601 Разходи за материали' });
    await page.getByLabel('Сметка', { exact: true }).press('Control+Enter');

    // The third line is the rest of the invoice: the amount and the IBAN learnt from line 1.
    await expect(page.getByRole('heading', { name: 'Разнасяне на ред 3' })).toBeVisible();
    await expect(page.getByRole('status')).toContainText('статия № 3');
    const rest = page
      .getByRole('list', { name: 'Предложения за разнасяне' })
      .getByRole('button')
      .first();
    await expect(rest).toContainText('сумата съвпада');
    await expect(rest).toContainText('IBAN на контрагента');
    const matchUrl = new URL(page.url()).pathname;

    await page.goto(firstLine);
    await expect(page.getByText('Осчетоводен със статия № 2')).toBeVisible();

    // Равняване: books 700,00 (1 000,00 − 300,00) + not yet posted 200,50 = the bank's 900,50.
    await page.goto(statementUrl);
    await expect(page.getByLabel('Дата на крайното салдо')).toHaveValue(`${y}-12-03`);
    await page.getByLabel('Крайно салдо по извлечението').fill('900');
    await page.getByLabel('Крайно салдо по извлечението').press('Enter');
    const rec = page.getByRole('table', { name: 'Равняване' });
    await expect(rec).toContainText('900,50');
    await expect(page.getByText('Има разлика')).toBeVisible();
    await expect(rec.getByRole('row', { name: /Разлика/ })).toContainText('-0,50');
    await page.getByLabel('Крайно салдо по извлечението').fill('900,50');
    await page.getByLabel('Крайно салдо по извлечението').press('Enter');
    await expect(page.getByText('Равнява се')).toBeVisible();
    await expect(rec.getByRole('row', { name: /Разлика/ })).toContainText('0,00');

    // CAMT.053 (version 001.02): no columns to choose; the bank's balances come with it.
    // 900,50 + 49,50 booked = 950,00; the pending entry is listed and skipped.
    const entry = (amt: string, sts: string, ref: string) =>
      `<Ntry><Amt Ccy="EUR">${amt}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Sts>${sts}</Sts><BookgDt><Dt>${y}-12-04</Dt></BookgDt><AcctSvcrRef>${ref}</AcctSvcrRef><BkTxCd/><NtryDtls><TxDtls><RltdPties><Dbtr><Nm>Друг клиент АД</Nm></Dbtr></RltdPties><RmtInf><Ustrd>Аванс</Ustrd></RmtInf></TxDtls></NtryDtls></Ntry>`;
    const bal = (code: string, amt: string, d: string) =>
      `<Bal><Tp><CdOrPrtry><Cd>${code}</Cd></CdOrPrtry></Tp><Amt Ccy="EUR">${amt}</Amt><CdtDbtInd>CRDT</CdtDbtInd><Dt><Dt>${y}-12-${d}</Dt></Dt></Bal>`;
    const camt = `<?xml version="1.0" encoding="UTF-8"?>
<Document xmlns="urn:iso:std:iso:20022:tech:xsd:camt.053.001.02"><BkToCstmrStmt>
<GrpHdr><MsgId>M1</MsgId><CreDtTm>${y}-12-04T18:00:00</CreDtTm></GrpHdr>
<Stmt><Id>S-04</Id><CreDtTm>${y}-12-04T18:00:00</CreDtTm><Acct><Id><IBAN>${value}</IBAN></Id><Ccy>EUR</Ccy></Acct>
${bal('OPBD', '900.50', '04')}${bal('CLBD', '950.00', '04')}
${entry('49.50', 'BOOK', 'CAMT-1')}${entry('7.00', 'PDNG', 'CAMT-2')}
</Stmt></BkToCstmrStmt></Document>`;
    await page.goto(importUrl);
    await page
      .getByLabel('Файл (.csv, .xlsx или CAMT.053 .xml)')
      .setInputFiles({ name: 'camt.xml', mimeType: 'application/xml', buffer: Buffer.from(camt) });
    await page.getByRole('button', { name: 'Прочети файла' }).press('Enter');
    await expect(page.getByText('извлечение CAMT.053')).toBeVisible();
    await expect(page.getByText('950,00 към 04.12.')).toBeVisible();
    await expect(
      page.getByText('Запис 2: не е осчетоводен от банката (статус PDNG)'),
    ).toBeVisible();
    await expect(page.getByText('Ще бъдат внесени 1 ред.')).toBeVisible();
    await page.getByRole('button', { name: 'Внеси' }).press('Enter');
    await expect(page.getByText('Извлечението е внесено.')).toBeVisible();
    await page.goto('/bank');
    await page.getByRole('link', { name: 'camt.xml' }).click();
    await expect(page).toHaveURL(/\/bank\/statements\/[0-9a-f-]{36}$/);
    const camtUrl = new URL(page.url()).pathname;
    await expect(page.getByText('Салдата са от файла на банката')).toBeVisible();
    await expect(page.getByLabel('Крайно салдо по извлечението')).toHaveCount(0);
    // Books 700,00 + not yet posted 200,50 and 49,50 = 950,00.
    await expect(page.getByText('Равнява се')).toBeVisible();

    await checkThemes(page, context, {
      bank: '/bank',
      'bank-import': importUrl,
      'bank-statement': statementUrl,
      'bank-match': matchUrl,
      'bank-matched': firstLine,
      'bank-statement-camt': camtUrl,
    });
  });
});
