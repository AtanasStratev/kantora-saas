import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Account codes, names and amounts are illustrative test data.
test.describe('cash, keyboard first', () => {
  test('desk, receipt and payment orders, limit warning, cash book, print, annul; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Каса ${randomBytes(3).toString('hex')} ООД`;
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
      ['501', 'Каса в евро'],
      ['503', 'Разплащателна сметка'],
      ['602', 'Разходи за външни услуги'],
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }

    // g n → the cash screen; the desk and its account.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('body').press('g');
    await page.locator('body').press('n');
    await expect(page).toHaveURL('/cash');
    await expect(page.getByText('Няма въведена каса')).toBeVisible();
    await page.getByLabel('Наименование на касата').fill('Централна');
    await page.getByLabel('Сметка от сметкоплана').selectOption({ label: '501 Каса в евро' });
    await page.getByLabel('Наименование на касата').press('Enter');
    await expect(page.getByRole('heading', { name: /Каса „Централна“/ })).toBeVisible();

    // A receipt from the bank, Ctrl+Enter.
    await page.getByRole('link', { name: 'Нов ордер' }).click();
    await expect(page.getByLabel('Вид')).toBeFocused();
    await page.getByLabel('Сума').fill('1000');
    await page.getByLabel('Получено от (име)').fill('Иван Иванов');
    await page.getByLabel('Основание').fill('Теглене от банката');
    await page
      .getByLabel('Кореспондираща сметка')
      .selectOption({ label: '503 Разплащателна сметка' });
    await page.getByLabel('Основание').press('Control+Enter');
    await expect(
      page.getByText(/Приходен касов ордер № 1 е осчетоводен: статия № 1\./),
    ).toBeVisible();

    // A payment over the cash balance is refused; a smaller one posts.
    await page.getByLabel('Вид').selectOption('payment');
    await page.getByLabel('Сума').fill('1500');
    await page.getByLabel('Платено на (име)').fill('Петър Петров');
    await page.getByLabel('Основание').fill('Ремонт');
    await page
      .getByLabel('Кореспондираща сметка')
      .selectOption({ label: '602 Разходи за външни услуги' });
    await page.getByLabel('Основание').press('Control+Enter');
    await expect(page.getByText(/Наличността в касата ще стане отрицателна/)).toBeVisible();
    await page.getByLabel('Сума').fill('200');
    await page.getByLabel('Основание').press('Control+Enter');
    await expect(page.getByText(/Разходен касов ордер № 1 е осчетоводен/)).toBeVisible();

    // At the cash payment limit: a warning to confirm first.
    await page.getByLabel('Вид').selectOption('receipt');
    await page.getByLabel('Сума').fill('6000');
    await page.getByLabel('Получено от (име)').fill('Иван Иванов');
    await page.getByLabel('Основание').fill('Теглене от банката');
    await page
      .getByLabel('Кореспондираща сметка')
      .selectOption({ label: '503 Разплащателна сметка' });
    await page.getByLabel('Основание').press('Control+Enter');
    const warning = page
      .getByRole('alert')
      .filter({ hasText: 'Закона за ограничаване на плащанията в брой' });
    await expect(warning).toContainText('5112,92 EUR');
    await expect(page.getByRole('button', { name: /Осчетоводи/ })).toBeDisabled();
    await page.getByLabel('Потвърждавам, че плащането е по изключение от закона').check();
    await page.getByLabel('Основание').press('Control+Enter');
    await expect(page.getByText(/Приходен касов ордер № 2 е осчетоводен/)).toBeVisible();

    // The cash book: 1000 + 6000 − 200.
    await page.goto('/cash');
    await page.getByRole('link', { name: 'Касова книга' }).click();
    await expect(page.getByTestId('book-receipts')).toHaveText(/7\s000,00/);
    await expect(page.getByTestId('book-payments')).toHaveText('200,00');
    await expect(page.getByTestId('book-closing')).toHaveText(/6\s800,00/);

    // The printed order, then the annulment of the payment (typed confirmation).
    await page.goto('/cash');
    await page.getByRole('link', { name: 'РКО № 1' }).click();
    await expect(page.getByRole('heading', { name: 'Разходен касов ордер № 1' })).toBeVisible();
    await expect(page.getByTestId('order-amount')).toHaveText('200,00 EUR');
    const printUrl = new URL(page.url()).pathname;
    await page.goto('/cash');
    await page
      .getByRole('row', { name: /РКО № 1/ })
      .getByRole('button', { name: 'Анулирай' })
      .press('Enter');
    await page.getByRole('dialog').getByRole('textbox').fill('анулирай');
    await page.getByRole('dialog').getByRole('button', { name: 'Анулирай' }).press('Enter');
    await expect(page.getByRole('row', { name: /РКО № 1/ })).toContainText('(анулиран)');
    // In the cash book the annulled payment stays a payment, with a minus.
    await page.getByRole('link', { name: 'Касова книга' }).click();
    await expect(page.getByTestId('book-receipts')).toHaveText(/7\s000,00/);
    await expect(page.getByTestId('book-payments')).toHaveText('0,00');
    await expect(page.getByTestId('book-closing')).toHaveText(/7\s000,00/);

    await checkThemes(page, context, {
      cash: '/cash',
      'cash-new': '/cash/new',
      'cash-book': '/cash/book',
      'cash-order': printUrl,
    });
  });
});
