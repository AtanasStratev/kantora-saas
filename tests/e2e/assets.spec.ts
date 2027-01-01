import { expect, test } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { xlsx } from './xlsx';
import { startIn } from './company-year';
import { OWNER_STATE } from './owner';

test.use({ storageState: OWNER_STATE });

// Account codes, names and amounts are illustrative test data.
test.describe('fixed asset settings, keyboard first', () => {
  test('asset group, asset policy, register: new asset, threshold, correction; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(240_000);
    const company = `ДМА ${randomBytes(3).toString('hex')} ООД`;
    await page.goto('/companies');
    await page.getByLabel('Наименование').fill(company);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
    await startIn(company, 2026);
    await page.locator('body').press('Control+Shift+K');
    await page.keyboard.type(company);
    await page.keyboard.press('Enter');
    await expect(page.locator('header')).toContainText(company);
    await page.goto('/accounts');
    for (const [code, name] of [
      ['204', 'Компютърна техника'],
      ['2414', 'Амортизация на компютърна техника'],
      ['603', 'Разходи за амортизация'],
      ['699', 'Други разходи'],
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }

    // g m → the asset settings.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('body').press('g');
    await page.locator('body').press('m');
    await expect(page).toHaveURL('/assets');
    await expect(page.getByText('Няма групи активи')).toBeVisible();
    await page.getByRole('link', { name: 'Настройки' }).click();
    await expect(page).toHaveURL('/assets/settings');

    await page.getByLabel('Наименование на групата').fill('Компютри');
    await page.getByLabel('Сметка на актива').selectOption({ label: '204 Компютърна техника' });
    await page
      .getByLabel('Сметка на натрупаната амортизация')
      .selectOption({ label: '2414 Амортизация на компютърна техника' });
    await page
      .getByLabel('Сметка на разхода за амортизация')
      .selectOption({ label: '603 Разходи за амортизация' });
    await page.getByLabel('Данъчна категория (ЗКПО, чл. 55)').selectOption('4');
    await page.getByLabel('Полезен живот, години (по подразбиране)').fill('3');
    await page.getByLabel('Полезен живот, години (по подразбиране)').press('Enter');
    const row = page.getByRole('row', { name: /Компютри/ });
    await expect(row).toContainText('2414 Амортизация на компютърна техника');
    await expect(row).toContainText('IV');
    await expect(row).toContainText('3 г.');

    // The same account twice is refused.
    await page.getByLabel('Наименование на групата').fill('Грешна');
    await page.getByLabel('Сметка на актива').selectOption({ label: '204 Компютърна техника' });
    await page
      .getByLabel('Сметка на натрупаната амортизация')
      .selectOption({ label: '204 Компютърна техника' });
    await page
      .getByLabel('Сметка на разхода за амортизация')
      .selectOption({ label: '603 Разходи за амортизация' });
    await page.getByLabel('Наименование на групата').press('Enter');
    await expect(page.getByText(/трябва да са различни/)).toBeVisible();

    // Change: the useful life, from the keyboard.
    await page.getByRole('link', { name: 'Промени група „Компютри“' }).press('Enter');
    await expect(page.getByLabel('Наименование на групата')).toBeFocused();
    await page.getByLabel('Полезен живот, години (по подразбиране)').fill('4');
    await page.getByLabel('Полезен живот, години (по подразбиране)').press('Enter');
    await expect(page).toHaveURL('/assets/settings');
    await expect(page.getByRole('row', { name: /Компютри/ })).toContainText('4 г.');

    // The asset policy.
    await page.getByLabel('Праг на същественост по счетоводната политика').fill('500,00');
    await page
      .getByLabel('Начало на данъчната амортизация (ЗКПО, чл. 58, ал. 1)')
      .selectOption('next_month');
    await page
      .getByLabel('Сметка за балансовата стойност на отписаните активи')
      .selectOption({ label: '699 Други разходи' });
    await page.getByRole('button', { name: 'Запиши политиката' }).click();
    await expect(page.getByRole('status').filter({ hasText: 'Записано.' })).toBeVisible();
    await expect(page.locator('dl')).toContainText('500,00');
    await expect(page.locator('dl')).toContainText('от следващия месец');

    // The register: a new asset, keyboard first. The group fills category and life.
    await page.getByRole('link', { name: '← Регистър на активите' }).click();
    await expect(page.getByText('Няма въведени активи')).toBeVisible();
    await page.getByRole('link', { name: 'Нов актив' }).click();
    await expect(page.getByLabel('Група')).toBeFocused();
    await page.getByLabel('Група').selectOption({ label: 'Компютри (204 Компютърна техника)' });
    await expect(page.getByLabel('Инвентарен номер')).toHaveValue('1');
    await expect(page.getByLabel('Полезен живот, месеци')).toHaveValue('48');
    await expect(page.getByLabel('Данъчна категория (ЗКПО, чл. 55)')).toHaveValue('4');
    await page.getByLabel('Наименование', { exact: true }).fill('Лаптоп');
    await page.getByLabel('Дата на придобиване').fill('2026-03-10');
    await page.getByLabel('Въведен в употреба на').fill('2026-03-15');
    // Under the policy threshold (500 €) and under 700 лв. = 357,90 €: refused.
    await page.getByLabel(/Отчетна стойност/).fill('300');
    await page.getByLabel(/Отчетна стойност/).press('Control+Enter');
    await expect(page.getByText(/под прага за данъчен амортизируем актив/)).toBeVisible();
    await page.getByLabel(/Отчетна стойност/).fill('1 200,00');
    await page.getByLabel('Документ за придобиване').fill('Фактура 100/10.03.2026');
    await page.getByLabel('Документ за придобиване').press('Control+Enter');
    await expect(page).toHaveURL('/assets');
    const asset = page.getByRole('row', { name: /Лаптоп/ });
    await expect(asset).toContainText('1 200,00');
    await expect(asset).toContainText('EUR');
    await expect(asset).toContainText('4 г.');
    await expect(asset).toContainText('15.03.2026');

    // Correction: the useful life.
    await page.getByRole('link', { name: '1', exact: true }).press('Enter');
    await expect(page.getByRole('heading', { name: /Актив № 1 „Лаптоп“/ })).toBeVisible();
    await page.getByLabel('Полезен живот, месеци').fill('36');
    await expect(page.getByText('= 3 г.')).toBeVisible();
    await page.getByLabel('Полезен живот, месеци').press('Enter');
    await expect(page).toHaveURL('/assets');
    await expect(page.getByRole('row', { name: /Лаптоп/ })).toContainText('3 г.');

    // A norm over the maximum of category IV (50 %) is refused.
    await page.getByRole('link', { name: '1', exact: true }).press('Enter');
    await page.getByLabel('Данъчна норма, %').fill('60');
    await page.getByLabel('Данъчна норма, %').press('Enter');
    await expect(page.getByText(/над максималната по ЗКПО, чл. 55 \(50 %\)/)).toBeVisible();
    await page.getByLabel('Данъчна норма, %').fill('');
    await page.getByRole('link', { name: 'Амортизационни планове' }).click();

    // Both plans: accounting from April (month after use), tax from April (policy: next month).
    await expect(page.getByRole('heading', { name: /Амортизационни планове: № 1/ })).toBeVisible();
    const acc = page.getByRole('table', { name: 'Счетоводен план по години' });
    await expect(acc.getByRole('row', { name: /^2026 9/ })).toContainText('299,97 EUR');
    const tax = page.getByRole('table', { name: 'Данъчен план по години' });
    await expect(tax.getByRole('row', { name: /^2026 9/ })).toContainText('450,00 EUR');
    await expect(tax.getByRole('row', { name: /^2027 12/ })).toContainText('600,00 EUR');
    await expect(page.getByText(/норма 50 % \(максималната\)/)).toBeVisible();
    await page.getByText(/По месеци \(36\)/).press('Enter');
    await expect(page.getByRole('table', { name: 'Счетоводен план по месеци' })).toBeVisible();
    const planUrl = page.url();
    const assetUrl = planUrl.replace(/\/plan$/, '');

    // Monthly accrual in December 2026: from April 2026, missed months caught up.
    const months = 9;
    await page.locator('body').press('Alt+P');
    await page.keyboard.type('дек');
    await page.keyboard.press('Enter');
    await expect(page.locator('header')).toContainText('декември 2026');
    await page.goto('/assets');
    await page.getByRole('link', { name: 'Начисляване' }).click();
    await expect(page).toHaveURL('/assets/depreciation');
    const total = (33.33 * months).toFixed(2).replace('.', ',');
    await expect(page.getByTestId('dep-1')).toContainText(`${months}`);
    await expect(page.getByTestId('dep-total')).toHaveText(total);
    await expect(
      page.getByRole('table', { name: 'Статия по групи' }).getByRole('row', { name: /Компютри/ }),
    ).toContainText(`6032414${total}`);
    await page.getByRole('button', { name: /Начисли амортизациите/ }).press('Control+Enter');
    await expect(page.getByRole('status')).toContainText('Амортизациите са начислени: статия №');
    // The accrued asset is locked.
    await page.goto(assetUrl);
    await expect(page.getByText(/Активът има начислена амортизация/)).toBeVisible();
    await page.getByLabel('Полезен живот, месеци').fill('24');
    await page.getByLabel('Полезен живот, месеци').press('Enter');
    await expect(page.getByRole('alert').filter({ hasText: /вече не се променят/ })).toBeVisible();
    // Undo: storno.
    await page.goto('/assets/depreciation');
    await page.getByRole('button', { name: /Отмени начисляването/ }).click();
    await expect(page.getByText('Начисляването е отменено със сторно.')).toBeVisible();
    await expect(page.getByRole('table', { name: 'Начисления' })).toContainText(
      /отменено \(сторно №/,
    );
    await expect(page.getByTestId('dep-total')).toHaveText(total);

    // Changes: a tax norm for 2027 and a suspension entered by mistake, then removed.
    await page.goto(planUrl);
    await page.getByLabel('Вид на промяната').selectOption('tax_rate');
    await page.getByLabel('Година').fill('2027');
    await page.getByLabel('Данъчна норма, %').fill('30');
    await page.getByLabel('Данъчна норма, %').press('Control+Enter');
    const changes = page.getByRole('table', { name: 'Промени по актива' });
    await expect(changes).toContainText('норма 30 %');
    await expect(tax.getByRole('row', { name: /^2027 12/ })).toContainText('360,00 EUR');
    await page.getByLabel('Вид на промяната').selectOption('suspend');
    await page.getByLabel('Изведен от употреба на').fill('2026-12-01');
    await page.getByLabel('Документ').fill('Протокол 5');
    await page.getByLabel('Документ').press('Enter');
    await expect(changes).toContainText('Протокол 5');
    await page.getByRole('button', { name: 'Премахни промяната от 01.12.2026' }).press('Enter');
    await expect(changes).not.toContainText('Протокол 5');

    // Disposal: scrapped on 15.10.2026. Accounting April–October (7 × 33,33), tax April–
    // September (6 × 50,00): the asset leaves the tax plan at the start of October.
    await page.goto(planUrl);
    await page.getByRole('link', { name: 'Отписване' }).click();
    await expect(page.getByRole('heading', { name: /Отписване: № 1 „Лаптоп“/ })).toBeVisible();
    await page.getByLabel('Вид на отписването').selectOption('scrap');
    await page.getByLabel('Дата на отписване').fill('2026-10-15');
    const entry = page.getByRole('table', { name: 'Статия за отписването' });
    await expect(entry.getByRole('row', { name: /2414 Амортизация/ })).toContainText('233,31');
    await expect(entry.getByRole('row', { name: /699 Други разходи/ })).toContainText('966,69');
    await expect(entry.getByRole('row', { name: /204 Компютърна/ })).toContainText(/1\s200,00/);
    await expect(page.getByText(/данъчна стойност 900,00 EUR/)).toBeVisible();
    await page.getByLabel('Документ').fill('Протокол за брак 1');
    await page.getByLabel('Документ').press('Control+Enter');
    await expect(
      page.getByRole('heading', { name: 'Отписан на 15.10.2026: бракуване' }),
    ).toBeVisible();
    // Undo by storno, then the disposal again.
    await page.getByRole('button', { name: 'Отмени отписването' }).click();
    await expect(page.getByText(/статия № \d+, сторно № \d+/)).toBeVisible();
    await page.getByLabel('Вид на отписването').selectOption('scrap');
    await page.getByLabel('Дата на отписване').fill('2026-10-15');
    await expect(entry).toContainText('966,69');
    await page.getByLabel('Дата на отписване').press('Control+Enter');
    await expect(page.getByRole('heading', { name: /Отписан на 15.10.2026/ })).toBeVisible();
    const disposalUrl = new URL(page.url()).pathname;
    await page.goto('/assets');
    await expect(page.getByRole('row', { name: /Лаптоп/ })).toContainText('отписан 15.10.2026');
    await page.goto(assetUrl);
    await expect(page.getByText(/Активът е отписан на 15.10.2026/)).toBeVisible();

    // Import from Excel: a printer taken over with 750 лв. charged by 31.12.2025 (18 months).
    await page.goto('/assets');
    await page.getByRole('link', { name: 'Внос на активи' }).click();
    await expect(page.getByLabel('Натрупаните амортизации са към')).toHaveValue('2025-12-31');
    const columns = [
      'Инв. №',
      'Наименование',
      'Група',
      'Дата на придобиване',
      'В употреба от',
      'Отчетна стойност',
      'Полезен живот, месеци',
      'Натрупана амортизация',
      'Натрупана данъчна амортизация',
    ];
    const printer = (group: string) =>
      xlsx({
        Активи: [
          columns,
          [
            '20',
            'Принтер',
            group,
            '15.06.2024',
            '20.06.2024',
            '1 500,00',
            '36',
            '750,00',
            '600,00',
          ],
        ],
      });
    const upload = page.getByLabel('Файл (.xlsx, до 10 MB)');
    await upload.setInputFiles({
      name: 'aktivi.xlsx',
      mimeType: 'application/octet-stream',
      buffer: printer('Мебели'),
    });
    await upload.press('Control+Enter');
    await expect(
      page.getByRole('table', { name: 'Проблеми във файла' }).getByRole('row', { name: /^2 / }),
    ).toContainText('Няма група „Мебели“');
    await upload.setInputFiles({
      name: 'aktivi.xlsx',
      mimeType: 'application/octet-stream',
      buffer: printer('Компютри'),
    });
    await upload.press('Control+Enter');
    await expect(page.getByRole('status')).toContainText('Проверката мина: 1 актива.');
    await upload.press('Control+Enter');
    await expect(page.getByRole('status')).toHaveText('Внесени са 1 актива.');
    await page.getByRole('link', { name: 'Към регистъра' }).click();
    await page.getByRole('link', { name: 'Принтер' }).click();
    await expect(page.getByText(/Поет от досегашната програма: към 31.12.2025/)).toBeVisible();
    // On 01.01.2026: 766,94 and 383,47 €; (766,94 − 383,47) / 18 = 21,30 a month.
    await expect(acc.getByRole('row', { name: /^2026 12/ })).toContainText('255,60 EUR');

    // Reports: the register at the month end against the ledger, and the year for the ГДД.
    await page.goto('/assets');
    await page.getByRole('link', { name: 'Към дата и равняване' }).click();
    await expect(
      page.getByRole('heading', { name: 'Регистър на ДМА към 31.12.2026' }),
    ).toBeVisible();
    await expect(
      page.getByRole('table', { name: 'Активи' }).getByRole('row', { name: /Принтер/ }),
    ).toContainText('766,94383,47383,47255,60');
    await expect(page.getByRole('row', { name: /^204 / })).toBeVisible();
    const download = page.waitForEvent('download');
    await page.getByRole('link', { name: 'Excel', exact: true }).click();
    expect((await download).suggestedFilename()).toBe('registar-dma-2026-12-31.xlsx');
    await page.goto('/assets');
    await page.getByRole('link', { name: 'Данъчни амортизации' }).click();
    // The laptop written off on 15.10.2026: + book value 966,69, − tax value 900,00 (чл. 66).
    const laptopRow = page
      .getByRole('table', { name: 'Амортизации за годината' })
      .getByRole('row', { name: /Лаптоп/ });
    await expect(laptopRow).toContainText('966,69');
    await expect(laptopRow).toContainText('900,00');

    await checkThemes(page, context, {
      'asset-import': '/assets/import',
      'asset-register-report': '/assets/register-report',
      'asset-tax-year': '/assets/tax-year',
      'asset-disposal': disposalUrl,
      assets: '/assets',
      'asset-depreciation': '/assets/depreciation',
      'asset-new': '/assets/new',
      'asset-plan': new URL(planUrl).pathname,
      'asset-settings': '/assets/settings',
    });
  });
});
