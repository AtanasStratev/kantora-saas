import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { readFile } from 'node:fs/promises';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// A fictitious IBAN with valid check digits (ISO 13616) and a fictitious EIK (91…).
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};

async function addAccount(page: Page, code: string, name: string) {
  await page.getByLabel('Код').fill(code);
  await page.getByLabel('Наименование').fill(name);
  await page.keyboard.press('Enter');
  await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
}

test('SAF-T files (monthly, annual, on request): header data, counterparty city, downloads, check (ADR-0057–0060)', async ({
  page,
  context,
}) => {
  test.setTimeout(300_000);
  const company = `SAF-T месец ${randomBytes(3).toString('hex')} ООД`;
  const eik = `91${String(Date.now()).slice(-7)}`;
  await page.goto('/companies');
  await page.getByLabel('Наименование').fill(company);
  await page.getByLabel('ЕИК (по желание)').fill(eik);
  await page.getByLabel('Наименование').press('Enter');
  await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
  await page.locator('body').press('Control+Shift+K');
  await page.keyboard.type(company);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(company);

  await page.goto('/accounts');
  await addAccount(page, '503', 'Разплащателна сметка в евро');
  await page.goto('/accounts/saft');
  await page.getByRole('button', { name: /Попълни предложенията/ }).click();
  await expect(page.getByText(/Попълнени са 1 сметк/)).toBeVisible();

  // A counterparty with its city, set on its page (the SAF-T details open while it is missing).
  await page.goto('/counterparties');
  await page.getByLabel('Наименование').fill('Клиент ООД');
  await page.getByLabel('Населено място').fill('Варна');
  await page.getByLabel('Наименование').press('Enter');
  await page.getByRole('link', { name: 'Клиент ООД' }).click();
  await expect(page.getByText('Данни за SAF-T — Варна')).toBeVisible();
  await page.getByText('Данни за SAF-T — Варна').click();
  await page.getByLabel('Населено място').fill('Бургас');
  await page.getByLabel('Свързано лице').press('Space');
  await page.getByLabel('Населено място').press('Enter');
  await expect(page.getByText('Данни за SAF-T — Бургас, свързано лице')).toBeVisible();

  // The palette finds the page (no "g" letter is left for it).
  await page.locator('body').press('Control+K');
  await page.keyboard.type('SAF-T файл');
  await page.keyboard.press('Enter');
  await expect(page).toHaveURL(/\/saft$/);
  await expect(page.getByRole('heading', { name: /^SAF-T — / })).toBeVisible();
  // In the monthly, the annual and the on-request section.
  await expect(
    page.getByText('Липсват адресът, лицето за контакт или групата на фирмата'),
  ).toHaveCount(3);
  await expect(page.getByText('Фирмата няма активна банкова сметка')).toHaveCount(3);
  await expect(page.getByRole('link', { name: /Изтегли/ })).toHaveCount(0);

  // The header data, by keyboard; the database refuses a missing contact.
  await page.getByLabel('Населено място').fill('София');
  await page.getByLabel('Област').selectOption('BG-22');
  await page.getByLabel('Име', { exact: true }).fill('Мария');
  await page.getByLabel('Фамилия').fill('Тестова');
  await page.getByLabel('Телефон').fill('0888000000');
  await page.getByLabel('Имейл').fill('не-е-имейл');
  await page.getByLabel('Имейл').press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'Невалиден имейл.' })).toBeVisible();
  await page.getByLabel('Имейл').fill('saft@test.local');
  await page.getByLabel('Част от група ли е фирмата').selectOption('4');
  await page.getByLabel('Крайното предприятие майка е').selectOption('foreign');
  await page.getByLabel('Наименование на кирилица').fill('Майка ГмбХ');
  await page.getByLabel('Имейл').press('Enter');
  await expect(page.getByRole('alert').filter({ hasText: 'на латиница' })).toBeVisible();
  await page.getByLabel('Наименование на латиница').fill('Mutter GmbH');
  await page.getByLabel('Държава').selectOption('DE');
  await page.getByLabel('Имейл').press('Enter');
  await expect(page.getByRole('status').filter({ hasText: 'Записано.' })).toBeVisible();
  await expect(
    page.getByText('Липсват адресът, лицето за контакт или групата на фирмата'),
  ).toHaveCount(0);

  // The bank account, then the file.
  await page.goto('/bank');
  await page.getByLabel('Наименование').fill('Разплащателна');
  await page.getByLabel('Банка', { exact: true }).fill('Тест банка');
  await page.getByLabel('IBAN').fill(iban('TEST00000000000001'));
  await page.getByLabel('Сметка от сметкоплана').selectOption({
    label: '503 Разплащателна сметка в евро',
  });
  await page.getByLabel('Наименование').press('Enter');
  await expect(page.getByRole('row', { name: /Разплащателна Тест банка/ })).toBeVisible();

  await page.goto('/saft');
  await expect(page.getByText('Нищо не липсва за този период.')).toBeVisible();
  const link = page.getByRole('link', { name: new RegExp(`Изтегли ${eik}_\\d{2}_\\d{4}\\.xml`) });
  const [download] = await Promise.all([page.waitForEvent('download'), link.click()]);
  expect(download.suggestedFilename()).toMatch(new RegExp(`^${eik}_\\d{2}_\\d{4}\\.xml$`));
  const xml = await readFile(await download.path(), 'utf8');
  expect(xml.startsWith('<?xml version="1.0" encoding="UTF-8"?>')).toBe(true);
  expect(xml).toContain(`<nsSAFT:RegistrationNumber>${eik}</nsSAFT:RegistrationNumber>`);
  expect(xml).toContain(`<nsSAFT:IBANNumber>${iban('TEST00000000000001')}</nsSAFT:IBANNumber>`);
  expect(xml).toContain('<nsSAFT:IsPartOfGroup>4</nsSAFT:IsPartOfGroup>');
  expect(xml).toContain('<nsSAFT:UltimateOwnerNameLatinForeign>Mutter GmbH<');
  expect(xml).toContain('<nsSAFT:HeaderComment>M</nsSAFT:HeaderComment>');
  expect(xml.trimEnd().endsWith('</nsSAFT:AuditFile>')).toBe(true);

  // The annual file of the same year: no assets, so no movements (SD.AT.2) and one
  // placeholder record (ADR-0058).
  await expect(page.getByText(/Нищо не липсва за \d{4} г\./)).toBeVisible();
  const annualLink = page.getByRole('link', { name: new RegExp(`Изтегли ${eik}_\\d{4}\\.xml`) });
  const [annual] = await Promise.all([page.waitForEvent('download'), annualLink.click()]);
  expect(annual.suggestedFilename()).toMatch(new RegExp(`^${eik}_\\d{4}\\.xml$`));
  const axml = await readFile(await annual.path(), 'utf8');
  expect(axml).toContain('<nsSAFT:HeaderComment>A</nsSAFT:HeaderComment>');
  expect(axml).toContain('<nsSAFT:NumberOfAssetTransactions>0</nsSAFT:NumberOfAssetTransactions>');
  expect(axml).not.toContain('<nsSAFT:Asset>');

  // The file on request: the period by keyboard; a reversed period is refused, then the file
  // of a company without stock (zero records, ADR-0059).
  const year = (await page.locator('header').innerText()).match(/20\d\d/)?.[0] ?? '2026';
  await page.getByLabel('От дата').fill(`${year}-12-20`);
  await page.getByLabel('До дата').fill(`${year}-12-10`);
  await page.getByLabel('До дата').press('Enter');
  await expect(page.getByText('Началната дата е след крайната.')).toBeVisible();
  await page.getByLabel('От дата').fill(`${year}-12-01`);
  await page.getByLabel('До дата').fill(`${year}-12-15`);
  await page.getByRole('button', { name: 'Провери периода' }).click();
  await expect(page.getByText(`Нищо не липсва за 01.12.${year}–15.12.${year}.`)).toBeVisible();
  const odName = `${eik}_01_12_${year}_15_12_${year}.xml`;
  const [od] = await Promise.all([
    page.waitForEvent('download'),
    page.getByRole('link', { name: `Изтегли ${odName}` }).click(),
  ]);
  expect(od.suggestedFilename()).toBe(odName);
  const oxml = await readFile(await od.path(), 'utf8');
  expect(oxml).toContain('<nsSAFT:HeaderComment>D</nsSAFT:HeaderComment>');
  expect(oxml).toContain(`<nsSAFT:SelectionEndDate>${year}-12-15</nsSAFT:SelectionEndDate>`);
  expect(oxml).toContain('<nsSAFT:NumberOfMovementLines>0</nsSAFT:NumberOfMovementLines>');
  expect(oxml).toContain(`<nsSAFT:OwnerID>10${eik}</nsSAFT:OwnerID>`);

  // The check in the program (ADR-0060): each file generated in memory, against the NRA XSD
  // and the business rules. The on-request check keeps the period; all by keyboard.
  await page.getByRole('link', { name: 'Провери файла — при поискване' }).focus();
  await page.keyboard.press('Enter');
  await expect(page.locator('#check-ondemand')).toContainText(
    'Проверен: отговаря на схемата на НАП',
  );
  await expect(page.locator('#check-ondemand')).toContainText(odName);
  await page.getByRole('link', { name: /^Провери файла за \d{2}\.\d{4}$/ }).click();
  await expect(page.locator('#check-monthly')).toContainText(
    'Проверен: отговаря на схемата на НАП (XSD, версия 1.0.3) и на правилата на пакета.',
  );
  await page.getByRole('link', { name: /^Провери файла — годишен за \d{4}$/ }).click();
  await expect(page.locator('#check-annual')).toContainText('Проверен: отговаря на схемата на НАП');
  await expect(page.locator('#check-annual')).toContainText(/SHA-256 [0-9a-f]{12}…/);

  // Nothing is locked in the new company: each section warns (ADR-0061).
  await expect(page.getByRole('note').filter({ hasText: 'незаключен период' })).toHaveCount(3);
  // The history: the three downloads and the three checks, each with its SHA-256.
  const history = page.getByRole('table', { name: 'История на файловете SAF-T' });
  await expect(history.getByRole('row')).toHaveCount(7);
  await expect(
    history.getByRole('row', { name: new RegExp(`изтегляне.*${eik}_\\d{4}\\.xml`) }),
  ).toHaveCount(1);
  await expect(history.getByRole('row', { name: /проверка без несъответствия/ })).toHaveCount(3);
  await expect(history.getByText(/^[0-9a-f]{64}$/).first()).toBeVisible();

  await checkThemes(page, context, {
    'saft-monthly': '/saft',
    'saft-check': '/saft?check=monthly#file',
  });
});
