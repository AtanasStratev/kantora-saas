import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Account codes, the supplier and its VAT number are fictitious test data (ADR-0064).
test.describe('Protocols by чл. 117, keyboard first', () => {
  test('first number, an acquisition, a decrease, an annulment, ledgers, three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Протокол ${randomBytes(3).toString('hex')} ООД`;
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
      ['4531', 'ДДС покупки'],
      ['4532', 'ДДС продажби'],
    ] as const) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }
    await page.goto('/counterparties');
    await page.getByLabel('Наименование').fill('Lieferant GmbH');
    await page.getByLabel('ДДС номер').fill('DE999999999');
    await page.getByLabel('Наименование').press('Enter');
    await expect(page.getByRole('link', { name: 'Lieferant GmbH' })).toBeVisible();

    await page.goto('/vat/settings');
    await page.getByLabel('ДДС номер на фирмата').fill('BG999999999');
    await page.getByLabel('ДДС номер на фирмата').press('Enter');
    await expect(page.getByText('ДДС номерът е запазен.')).toBeVisible();
    await page.getByLabel('Доставчици (покупки)').selectOption({ label: '401 Доставчици' });
    await page.getByLabel('ДДС за покупките').selectOption({ label: '4531 ДДС покупки' });
    await page.getByLabel('ДДС за продажбите').selectOption({ label: '4532 ДДС продажби' });
    await page.getByRole('button', { name: 'Запази', exact: true }).press('Enter');
    await expect(page.getByText('Настройките са запазени.')).toBeVisible();
    await page.getByLabel('Номер на първия протокол').fill('17');
    await page.getByLabel('Номер на първия протокол').press('Enter');
    await expect(page.getByText('Номерът е запазен.')).toBeVisible();

    // The acquisition: all dates are today, so the test does not depend on the day of the month.
    await page.goto('/vat');
    await page.getByRole('link', { name: 'Нов протокол' }).press('Enter');
    await expect(page.getByLabel('Какво е получено')).toBeFocused();
    const today = await page.getByLabel('Дата на протокола').inputValue();
    await page.getByLabel('Доставчик', { exact: true }).selectOption({
      label: 'Lieferant GmbH (DE999999999)',
    });
    await expect(page.getByTestId('protocol-dates')).toContainText('още не е изискуем');
    await page.getByLabel('Фактура на доставчика, номер').fill('RE-1');
    await page.getByLabel('Фактура на доставчика, дата').fill(today);
    await expect(page.getByTestId('protocol-dates')).toContainText(`изискуем на ${today}`);
    await page.getByLabel('Ред 1, сметка').selectOption({ label: '304 Стоки' });
    await page.getByLabel('Ред 1, стока или услуга').fill('Перални машини');
    await page.getByLabel('Ред 1, данъчна основа').fill('1000');
    await expect(page.getByTestId('protocol-vat-1')).toHaveText('200,00');
    // Goods without a quantity are refused, and nothing is posted.
    await page.getByLabel('Ред 1, данъчна основа').press('Control+Enter');
    await expect(page.getByText(/за стоки протоколът съдържа количество/)).toBeVisible();
    await page.getByLabel('Ред 1, количество').fill('4');
    await page.getByLabel('Ред 1, мярка').fill('бр.');
    await page.getByLabel('Ред 1, мярка').press('Control+Enter');
    const saved = page.getByRole('status').filter({ hasText: 'Протокол № 0000000017' });
    await expect(saved).toContainText('статии № 1 и № 2');

    // The paper has what чл. 117, ал. 2 requires.
    await saved.getByRole('link', { name: 'Отвори за печат' }).press('Enter');
    await expect(page).toHaveURL(/\/vat\/protocol\/[0-9a-f-]{36}$/);
    const paper = page.getByRole('article');
    for (const text of ['DE999999999', 'RE-1', '4 бр.', '1 000,00', '20 %', '200,00', 'чл. 84'])
      await expect(paper).toContainText(text);
    const first = new URL(page.url()).pathname;

    // A decrease by чл. 117, ал. 4 takes the supplier and the invoice of the first protocol.
    await page.goto('/vat/protocol/new');
    await page.getByLabel('Вид на протокола').selectOption('decrease');
    await page.getByLabel('Към протокол').selectOption({ label: `№ 0000000017 от ${today}` });
    await expect(page.getByLabel('Фактура на доставчика, номер')).toHaveValue('RE-1');
    await page.getByLabel('Основание за новия протокол').fill('Търговска отстъпка');
    await page.getByLabel('Ред 1, сметка').selectOption({ label: '304 Стоки' });
    await page.getByLabel('Ред 1, стока или услуга').fill('Перални машини');
    await page.getByLabel('Ред 1, данъчна основа').fill('100');
    await page.getByLabel('Ред 1, данъчна основа').press('Control+Enter');
    await expect(
      page.getByRole('status').filter({ hasText: 'Протокол № 0000000018' }),
    ).toBeVisible();

    await page.goto('/vat/ledger?book=sales');
    await expect(page.getByTestId('led-02-12')).toHaveText('900,00');
    await expect(page.getByTestId('led-02-22')).toHaveText('180,00');
    await page.goto('/vat/ledger?book=purchases');
    await expect(page.getByTestId('led-03-41')).toHaveText('180,00');
    const xlsx = await page.request.get(
      (await page.getByRole('link', { name: 'Excel', exact: true }).getAttribute('href')) ?? '',
    );
    expect(xlsx.headers()['content-type']).toContain('spreadsheetml');

    // The first cannot be annulled while the change stands; the change can.
    await page.goto(first);
    await page.getByRole('button', { name: 'Анулирай протокола' }).press('Enter');
    await page.getByLabel('Основание за анулирането').fill('Грешна фактура');
    await page.getByLabel('Основание за анулирането').press('Enter');
    await expect(page.getByText(/Първо анулирайте него/)).toBeVisible();
    await page.goto('/vat');
    await page.getByRole('link', { name: /№ 0000000018/ }).press('Enter');
    await page.getByRole('button', { name: 'Анулирай протокола' }).press('Enter');
    await expect(page.getByLabel('Дата на анулиране')).toBeFocused();
    await page.getByLabel('Основание за анулирането').fill('Грешна сума');
    await page.getByLabel('Основание за анулирането').press('Enter');
    await expect(page.getByRole('article')).toContainText('АНУЛИРАН');
    await expect(page.getByRole('article')).toContainText('Грешна сума');
    const annulled = new URL(page.url()).pathname;

    await page.goto('/vat/ledger?book=sales');
    await expect(page.getByTestId('led-02-22')).toHaveText('200,00');
    await page.goto('/vat/reconciliation');
    await expect(page.locator('main')).not.toContainText('статия без документ');
    await page.goto('/vat/settings');
    await expect(page.getByText(/Следващият протокол е № 0000000019/)).toBeVisible();

    await checkThemes(page, context, {
      'vat-protocol-new': '/vat/protocol/new',
      'vat-protocol': first,
      'vat-protocol-annulled': annulled,
      'vat-protocol-list': '/vat',
      'vat-protocol-ledger': '/vat/ledger?book=sales',
      'vat-protocol-settings': '/vat/settings',
    });
  });
});
