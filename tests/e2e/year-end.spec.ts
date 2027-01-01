import { expect, test, type Page } from '@playwright/test';
import { randomBytes } from 'node:crypto';
import { checkThemes } from './a11y';
import { startIn } from './company-year';
import { OWNER_STATE } from './owner';
import { xlsx } from './xlsx';

test.use({ storageState: OWNER_STATE });

// Account codes, names and amounts are illustrative test data, not a prescribed chart.

async function period(page: Page, search: string, label: string) {
  await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
  await page.locator('body').press('Alt+P');
  await page.keyboard.type(search);
  await page.keyboard.press('Enter');
  await expect(page.locator('header')).toContainText(label);
}

async function post(page: Page, date: string, rows: [string, 'D' | 'C', string][]) {
  await page.goto('/journal/new');
  const d = page.getByLabel(/Дата/);
  await d.press('Control+A');
  await page.keyboard.type(date);
  await page.keyboard.press('Enter');
  for (const [code, side, amount] of rows) {
    await page.keyboard.type(code);
    await expect(page.getByRole('option').first()).toBeVisible();
    await page.keyboard.press('Enter');
    if (side === 'C') await page.keyboard.press('Enter');
    await page.keyboard.type(amount);
    await page.keyboard.press('Enter');
    if (side === 'D') await page.keyboard.press('Enter');
    await page.keyboard.press('Enter');
  }
  await page.keyboard.press('Control+Enter');
  await expect(page.getByText(/е осчетоводена/)).toBeVisible();
}

test.describe('year-end closing, keyboard first', () => {
  test('mark 6 and 7, close to 123, open 2027, undo by storno; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Приключване ${randomBytes(3).toString('hex')} ООД`;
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
      ['123', 'Печалби и загуби от текущата година'],
      ['401', 'Доставчици'],
      ['503', 'Разплащателна сметка'],
      ['602', 'Разходи за външни услуги'],
      ['703', 'Приходи от продажби на услуги'],
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }

    await period(page, 'дек 2026', 'декември 2026');
    await post(page, '10.12', [
      ['503', 'D', '5000'],
      ['703', 'C', '5000'],
    ]);
    await post(page, '15.12', [
      ['602', 'D', '1234,56'],
      ['401', 'C', '1234,56'],
    ]);

    // g y → the year-end page. Nothing is marked yet.
    await page.evaluate(() => (document.activeElement as HTMLElement | null)?.blur());
    await page.locator('body').press('g');
    await page.locator('body').press('y');
    await expect(page).toHaveURL('/year-end');
    await expect(page.getByRole('heading', { name: 'Годишно приключване 2026 г.' })).toBeVisible();
    await expect(
      page.getByText('Отбележете по-долу сметките за приходи и разходи, които се приключват.'),
    ).toBeVisible();

    // Mark by prefix: 6 and 7.
    await page.getByLabel('Сметки, започващи с').fill('6, 7');
    await page.getByLabel('Сметки, започващи с').press('Enter');
    await expect(page.getByText('Променени сметки: 2.')).toBeVisible();
    await expect(page.getByLabel('602 Разходи за външни услуги: приключва се')).toBeChecked();
    await expect(page.getByLabel('503 Разплащателна сметка: приключва се')).not.toBeChecked();
    const entry = page.getByRole('table', { name: 'Статия за приключването' });
    await expect(entry.getByRole('row', { name: /703/ })).toContainText('5 000,00');
    await expect(entry.getByRole('row', { name: /602/ })).toContainText('1 234,56');
    await expect(entry.getByRole('row', { name: /финансовия резултат/ })).toContainText('3 765,44');
    await expect(page.getByText('Печалба преди данъци')).toBeVisible();

    // Close: the result account, Ctrl+Enter.
    await page
      .getByLabel('Сметка за финансовия резултат')
      .selectOption({ label: '123 Печалби и загуби от текущата година' });
    await page.getByLabel('Сметка за финансовия резултат').press('Control+Enter');
    await expect(page.getByText(/Годината е приключена със/)).toBeVisible();
    await expect(page.getByRole('link', { name: /статия № 3/ })).toBeVisible();

    // The trial balance: 602 and 703 are closed, 123 has the profit.
    await page.goto('/reports/trial-balance');
    await expect(page.getByRole('row', { name: /^123 / })).toContainText('3 765,44');

    // Open 2027.
    await page.goto('/year-end');
    await page.getByRole('button', { name: 'Открий 2027 г.…' }).press('Enter');
    await page.getByRole('button', { name: 'Открий', exact: true }).press('Enter');
    await expect(page.getByText('2027 г. е открита с 12 месеца.')).toBeVisible();

    await checkThemes(page, context, { 'year-end': '/year-end' });

    // Undo by storno; the year can be closed again.
    await page.getByRole('button', { name: 'Отмени приключването…' }).press('Enter');
    await page.getByRole('button', { name: 'Отмени приключването', exact: true }).press('Enter');
    await expect(page.getByRole('button', { name: 'Приключи годината' })).toBeVisible();
    await expect(page.getByText(/Годината е приключена/)).toHaveCount(0);
  });

  test('corporate tax: adjustment, a 2025 loss in leva, the tax entry, revoke; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Данък ${randomBytes(3).toString('hex')} ООД`;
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
      ['453', 'Разчети за корпоративен данък'],
      ['503', 'Разплащателна сметка'],
      ['602', 'Разходи за външни услуги'],
      ['609', 'Други разходи'],
      ['691', 'Разходи за данъци от печалбата'],
      ['703', 'Приходи от продажби на услуги'],
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }
    await period(page, 'дек 2026', 'декември 2026');
    await post(page, '10.12', [
      ['503', 'D', '5000'],
      ['703', 'C', '5000'],
    ]);
    await post(page, '11.12', [
      ['602', 'D', '1500'],
      ['503', 'C', '1500'],
    ]);
    await post(page, '12.12', [
      ['609', 'D', '500'],
      ['503', 'C', '500'],
    ]);
    await page.goto('/year-end');
    await page.getByLabel('Сметки, започващи с').fill('6, 7');
    await page.getByLabel('Сметки, започващи с').press('Enter');
    await expect(page.getByText('Променени сметки: 4.')).toBeVisible();

    await page.getByRole('link', { name: /Корпоративен данък и данни/ }).click();
    await expect(page).toHaveURL('/year-end/tax');
    const result = page.getByRole('table', { name: 'Данъчен финансов резултат' });
    await expect(result.getByRole('row', { name: /Счетоводен финансов резултат/ })).toContainText(
      '3 000,00',
    );

    // A non-deductible expense: an increase with its basis.
    await page.getByLabel('Основание').fill('ЗКПО, чл. 26, т. 1');
    await page.getByLabel('Сума').fill('500');
    await page.getByLabel('Описание').fill('Разходи, несвързани с дейността');
    await page.getByLabel('Описание').press('Enter');
    await expect(result.getByRole('row', { name: /Общо увеличения/ })).toContainText('500,00');

    // A 2025 loss in leva: 1000 лв. → 511,29 € deducted in full in 2026 (100 %).
    await page.getByLabel('Година на загубата').fill('2025');
    await page.getByLabel('Данъчна загуба').fill('1000');
    await page.getByLabel('Данъчна загуба').press('Enter');
    await expect(
      page.getByRole('table', { name: 'Данъчни загуби' }).getByRole('row', { name: /2025/ }),
    ).toContainText('511,29');
    await expect(result.getByRole('row', { name: /загуба от 2025 г./ })).toContainText('511,29');
    // 3500 − 511,29 = 2988,71; 10 % → 298,87.
    await expect(
      result.getByRole('row', { name: /^Данъчен финансов резултат ЗКПО/ }),
    ).toContainText('2 988,71');
    await expect(result.getByRole('row', { name: /Корпоративен данък/ })).toContainText('298,87');

    await page
      .getByLabel('Сметка за разхода за данък (Дт)')
      .selectOption({ label: '691 Разходи за данъци от печалбата' });
    await page
      .getByLabel('Сметка за задължението (Кт)')
      .selectOption({ label: '453 Разчети за корпоративен данък' });
    await page.getByLabel('Сметка за задължението (Кт)').press('Control+Enter');
    await expect(page.getByText(/Данъчният резултат е записан/)).toBeVisible();
    await expect(page.getByRole('link', { name: /статия № 4/ })).toBeVisible();
    await expect(page.getByRole('form', { name: 'Нова корекция' })).toHaveCount(0);

    for (const format of ['xlsx', 'pdf']) {
      const r = await page.request.get(`/export/corporate-tax?format=${format}`);
      expect(r.status()).toBe(200);
      expect(r.headers()['content-disposition']).toContain(`danachen-rezultat-2026.${format}`);
    }

    await checkThemes(page, context, { 'corporate-tax': '/year-end/tax' });

    await page.getByRole('button', { name: 'Отмени записа…' }).press('Enter');
    await page.getByRole('button', { name: 'Отмени записа', exact: true }).press('Enter');
    await expect(page.getByRole('button', { name: /Запиши данъчния резултат/ })).toBeVisible();
  });

  test('annual financial statements: map accounts by prefix, balance = liabilities, micro form; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `ГФО ${randomBytes(3).toString('hex')} ООД`;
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
      ['101', 'Записан капитал'],
      ['411', 'Клиенти'],
      ['503', 'Разплащателна сметка'],
      ['602', 'Разходи за външни услуги'],
      ['703', 'Приходи от продажби на услуги'],
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }
    await period(page, 'дек 2026', 'декември 2026');
    await post(page, '01.12', [
      ['503', 'D', '2000'],
      ['101', 'C', '2000'],
    ]);
    await post(page, '10.12', [
      ['411', 'D', '5000'],
      ['703', 'C', '5000'],
    ]);
    await post(page, '15.12', [
      ['602', 'D', '1234,56'],
      ['503', 'C', '1234,56'],
    ]);
    await page.goto('/year-end');
    await page.getByLabel('Сметки, започващи с').fill('6, 7');
    await page.getByLabel('Сметки, започващи с').press('Enter');
    await expect(page.getByText('Променени сметки: 2.')).toBeVisible();

    await page.getByRole('link', { name: /Баланс и отчет за приходите и разходите/ }).click();
    await expect(page).toHaveURL('/year-end/statements');
    await expect(page.getByRole('alert').filter({ hasText: 'Проверки' })).toContainText(
      'Сметки със салдо без ред (5)',
    );

    // Map by the start of the number, with the keyboard.
    await page.getByRole('link', { name: 'съпоставете ги' }).click();
    await expect(page).toHaveURL('/year-end/statements/mapping?only=unmapped');
    const map = async (statement: string, prefix: string, line: string, reverse?: string) => {
      await page.getByLabel('Отчет', { exact: true }).selectOption({ label: statement });
      await page.getByLabel('Сметки, които започват с').fill(prefix);
      await page.getByLabel('Ред', { exact: true }).selectOption({ label: line });
      if (reverse) {
        await page.getByLabel(/Ред при обратно салдо/).selectOption({ label: reverse });
      }
      await page.getByLabel('Сметки, които започват с').press('Control+Enter');
      // The mapped account leaves the list of accounts without a line.
      await expect(page.getByLabel(new RegExp(`^${prefix}\\d* .*: ред$`))).toHaveCount(0);
    };
    await map('Баланс', '50', '03413 Разплащателни сметки');
    await map(
      'Баланс',
      '41',
      '03210 Вземания от клиенти и доставчици',
      '07301 Получени аванси, до 1 година',
    );
    await map('Баланс', '10', '05120 Други видове записан капитал');
    await map('Приходи и разходи', '60', '10220 Външни услуги');
    await map('Приходи и разходи', '70', '15130 Услуги');
    await expect(page.getByText('Няма сметки.')).toHaveCount(2);

    await page.goto('/year-end/statements');
    await expect(page.getByRole('status').filter({ hasText: 'Проверки' })).toContainText(
      'Активът е равен на пасива',
    );
    const balance = page.getByRole('table', { name: 'Счетоводен баланс' });
    await expect(balance.getByRole('row', { name: /^Разплащателни сметки 03413/ })).toContainText(
      '765,44',
    );
    await expect(balance.getByRole('row', { name: /Сума на актива/ })).toContainText('5 765,44');
    await expect(
      balance.getByRole('row', { name: /^Текуща печалба \(загуба\) 05600/ }),
    ).toContainText('3 765,44');
    await expect(balance.getByRole('row', { name: /Сума на пасива/ })).toContainText('5 765,44');
    const income = page.getByRole('table', { name: 'Отчет за приходите и разходите' });
    await expect(income.getByRole('row', { name: /Г. Печалба/ })).toContainText('3 765,44');

    for (const [statement, file] of [
      ['balance', 'balans-2026-full'],
      ['income', 'opr-2026-full'],
    ]) {
      for (const format of ['xlsx', 'pdf']) {
        const r = await page.request.get(
          `/export/financial-statements?format=${format}&statement=${statement}&form=full&unit=units`,
        );
        expect(r.status()).toBe(200);
        expect(r.headers()['content-disposition']).toContain(`${file}.${format}`);
      }
    }

    // The category of the company chooses the form: a micro enterprise, in thousands.
    await page
      .getByLabel('Категория на предприятието (ЗСч, чл. 19)')
      .selectOption({ label: 'Микропредприятие' });
    await expect(page.getByLabel('Форма')).toHaveValue('micro');
    await page.getByLabel('Суми', { exact: true }).selectOption({ value: 'thousands' });
    await page.getByRole('button', { name: 'Покажи' }).press('Enter');
    await expect(page).toHaveURL(/unit=thousands/);
    await expect(balance.getByRole('row', { name: /^А. Собствен капитал 05000/ })).toContainText(
      '6',
    );
    await expect(
      income.getByRole('row', { name: /Финансов резултат \(печалба или загуба\)/ }),
    ).toContainText('4');

    await checkThemes(page, context, {
      'financial-statements': '/year-end/statements?form=full&unit=units',
      'fs-mapping': '/year-end/statements/mapping',
    });

    await page.goto('/year-end/statements');
    await page
      .getByLabel('Категория на предприятието (ЗСч, чл. 19)')
      .selectOption({ label: '— не е избрана —' });
    await expect(page.getByLabel('Форма')).toHaveValue('full');
  });

  test('IFRS: framework МСФО, statements by МСС 1 marked for expert review, НСИ data beside them; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `МСФО ${randomBytes(3).toString('hex')} АД`;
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
      ['101', 'Записан капитал'],
      ['503', 'Разплащателна сметка'],
      ['602', 'Разходи за външни услуги'],
      ['703', 'Приходи от продажби на услуги'],
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }
    await period(page, 'дек 2026', 'декември 2026');
    await post(page, '01.12', [
      ['503', 'D', '2000'],
      ['101', 'C', '2000'],
    ]);
    await post(page, '10.12', [
      ['503', 'D', '5000'],
      ['703', 'C', '5000'],
    ]);
    await post(page, '15.12', [
      ['602', 'D', '1234,56'],
      ['503', 'C', '1234,56'],
    ]);
    await page.goto('/year-end');
    await page.getByLabel('Сметки, започващи с').fill('6, 7');
    await page.getByLabel('Сметки, започващи с').press('Enter');
    await expect(page.getByText('Променени сметки: 2.')).toBeVisible();

    await page.goto('/year-end/statements');
    await page.getByLabel('Счетоводна рамка').selectOption({ label: 'МСФО' });
    await expect(page.getByRole('link', { name: 'Данни за ГОД към НСИ' })).toBeVisible();
    await expect(
      page.getByRole('note').filter({ hasText: 'чака проверка от експерт' }),
    ).toBeVisible();

    await page.getByRole('link', { name: 'Съпоставяне сметка → ред' }).click();
    await expect(page).toHaveURL('/year-end/statements/mapping?set=ifrs');
    const map = async (statement: string, prefix: string, line: string) => {
      await page.getByLabel('Отчет', { exact: true }).selectOption({ label: statement });
      await page.getByLabel('Сметки, които започват с').fill(prefix);
      await page.getByLabel('Ред', { exact: true }).selectOption({ label: line });
      await page.getByLabel('Сметки, които започват с').press('Control+Enter');
      await expect(page.getByLabel(new RegExp(`^${prefix}\\d* .*: ред$`))).not.toHaveValue('');
    };
    await map('Баланс', '50', 'A16 Парични средства и парични еквиваленти');
    await map('Баланс', '10', 'E01 Емитиран капитал');
    await map('Приходи и разходи', '60', 'X03 Разходи за външни услуги');
    await map('Приходи и разходи', '70', 'R01 Приходи');

    await page.goto('/year-end/statements?set=ifrs');
    await expect(page.getByRole('status').filter({ hasText: 'Проверки' })).toContainText(
      'Активът е равен на пасива',
    );
    const sfp = page.getByRole('table', { name: 'Отчет за финансовото състояние' });
    await expect(sfp.getByRole('row', { name: /^Общо активи/ })).toContainText('5 765,44');
    await expect(sfp.getByRole('row', { name: /^за годината/ })).toContainText('3 765,44');
    await expect(sfp.getByRole('row', { name: /^Общо собствен капитал и пасиви/ })).toContainText(
      '5 765,44',
    );
    const pl = page.getByRole('table', { name: 'Отчет за печалбата или загубата' });
    await expect(pl.getByRole('row', { name: /^Печалба \(загуба\) за периода/ })).toContainText(
      '3 765,44',
    );
    const r = await page.request.get(
      '/export/financial-statements?format=xlsx&statement=balance&form=full&unit=units&set=ifrs',
    );
    expect(r.status()).toBe(200);
    expect(r.headers()['content-disposition']).toContain('msfo-balans-2026-full.xlsx');

    // The НСИ data are for every enterprise: their own mapping.
    await page.getByRole('link', { name: 'Данни за ГОД към НСИ' }).click();
    await expect(page.getByRole('alert').filter({ hasText: 'Проверки' })).toContainText(
      'Сметки със салдо без ред (4)',
    );

    await checkThemes(page, context, {
      'financial-statements-ifrs': '/year-end/statements?set=ifrs',
    });

    await page.goto('/year-end/statements');
    await page.getByLabel('Счетоводна рамка').selectOption({ label: 'НСС' });
    await expect(page.getByRole('link', { name: 'Данни за ГОД към НСИ' })).toHaveCount(0);
  });

  test('carry-forward into 2027: preview, post, a correction of 2026 makes it stale, redo; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Пренос ${randomBytes(3).toString('hex')} ООД`;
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
      ['123', 'Печалби и загуби от текущата година'],
      ['401', 'Доставчици'],
      ['503', 'Разплащателна сметка'],
      ['602', 'Разходи за външни услуги'],
      ['703', 'Приходи от продажби на услуги'],
    ]) {
      await page.getByLabel('Код').fill(code);
      await page.getByLabel('Наименование').fill(name);
      await page.keyboard.press('Enter');
      await expect(page.getByRole('cell', { name, exact: true })).toBeVisible();
    }
    await period(page, 'дек 2026', 'декември 2026');
    await post(page, '10.12', [
      ['503', 'D', '5000'],
      ['703', 'C', '5000'],
    ]);
    await post(page, '15.12', [
      ['602', 'D', '1234,56'],
      ['401', 'C', '1234,56'],
    ]);

    await page.goto('/year-end');
    const blockers = page.getByRole('note', { name: 'Пречки за преноса' });
    await expect(blockers).toContainText('2027 г. не е открита.');
    await page.getByRole('button', { name: 'Открий 2027 г.…' }).press('Enter');
    await page.getByRole('button', { name: 'Открий', exact: true }).press('Enter');
    await expect(page.getByText('2027 г. е открита с 12 месеца.')).toBeVisible();
    await page.getByLabel('Сметки, започващи с').fill('6, 7');
    await page.getByLabel('Сметки, започващи с').press('Enter');
    await expect(page.getByText('Променени сметки: 2.')).toBeVisible();
    await expect(blockers).toContainText('първо приключете 2026 г.');
    await page
      .getByLabel('Сметка за финансовия резултат')
      .selectOption({ label: '123 Печалби и загуби от текущата година' });
    await page.getByLabel('Сметка за финансовия резултат').press('Control+Enter');
    await expect(page.getByText(/Годината е приключена със/)).toBeVisible();

    // The preview: the balances at 31.12.2026, Dt = Кт.
    await expect(blockers).toHaveCount(0);
    const preview = page.getByRole('table', { name: 'Начални салда за пренос' });
    await expect(preview.getByRole('row', { name: /^503 / })).toContainText('5 000,00');
    await expect(preview.getByRole('row', { name: /^401 / })).toContainText('1 234,56');
    await expect(preview.getByRole('row', { name: /^123 / })).toContainText('3 765,44');
    await expect(preview.getByRole('row', { name: /^Общо/ })).toContainText('5 000,00');
    await page.getByRole('button', { name: 'Пренеси салдата в 2027 г.' }).press('Enter');
    await expect(
      page.getByRole('status').filter({ hasText: 'Салдата са пренесени' }),
    ).toContainText('статия № 1');

    await checkThemes(page, context, { 'carry-forward': '/year-end#carry-forward' });

    // A correction of 2026 after the carry-forward: stale; redo = storno + new entry.
    await post(page, '20.12', [
      ['503', 'D', '100'],
      ['401', 'C', '100'],
    ]);
    await page.goto('/year-end');
    await expect(page.getByRole('alert').filter({ hasText: 'Салдата са пренесени' })).toContainText(
      '2026 г. е променена след преноса',
    );
    await page.getByRole('button', { name: 'Направи преноса наново…' }).press('Enter');
    await page.getByRole('button', { name: 'Направи преноса наново', exact: true }).press('Enter');
    // 2027: № 1 the first carry-forward, № 2 its reversal, № 3 the new one.
    await expect(
      page.getByRole('status').filter({ hasText: 'Салдата са пренесени' }),
    ).toContainText('статия № 3');
    await expect(page.getByText('2026 г. е променена след преноса')).toHaveCount(0);

    // The trial balance of January 2027 opens with the closing balances of 2026.
    await period(page, 'яну 2027', 'януари 2027');
    await page.goto('/reports/trial-balance');
    await expect(page.getByRole('row', { name: /^503 / })).toContainText('5 100,00');
    await expect(page.getByRole('row', { name: /^401 / })).toContainText('1 334,56');
  });

  test('the filed statements of 2025 as the comparative year: template, import in thousands of leva, remove; three themes', async ({
    page,
    context,
  }) => {
    test.setTimeout(300_000);
    const company = `Нова ${randomBytes(3).toString('hex')} ЕООД`;
    await page.goto('/companies');
    await page.getByLabel('Наименование').fill(company);
    await page.keyboard.press('Enter');
    await expect(page.getByRole('cell', { name: company, exact: true })).toBeVisible();
    await startIn(company, 2026);
    await page.locator('body').press('Control+Shift+K');
    await page.keyboard.type(company);
    await page.keyboard.press('Enter');
    await expect(page.locator('header')).toContainText(company);
    await period(page, 'дек 2026', 'декември 2026');

    await page.goto('/year-end/statements');
    const template = await page.request.get(
      '/export/financial-statements?format=xlsx&template=prior&unit=units',
    );
    expect(template.status()).toBe(200);
    expect(template.headers()['content-disposition']).toContain('gfo-2025-obrazec.xlsx');

    const file = (rows: string[][]) => ({
      name: 'gfo-2025.xlsx',
      mimeType: 'application/octet-stream',
      buffer: xlsx({ 'ГФО 2025': [['Статия', 'Код на реда', '2025 г.'], ...rows] }),
    });
    const upload = page.getByLabel('Попълненият образец (.xlsx)');
    await upload.setInputFiles(file([['Парични средства', '03413', '4']]));
    await upload.press('Control+Enter');
    await expect(page.getByRole('alert').filter({ hasText: 'Файлът не е внесен.' })).toContainText(
      'Във файла няма статии от отчета за приходите и разходите',
    );
    await upload.setInputFiles(
      file([
        ['Парични средства', '03413', '4'],
        ['Записан капитал', '05120', '3'],
        ['Приходи от услуги', '15130', '2'],
        ['Външни услуги', '10220', '1'],
        ['Сума на пасива', '08500', '5'],
      ]),
    );
    await page.getByLabel('Сумите във файла са в').selectOption({ label: 'хиляди лева' });
    await upload.press('Control+Enter');
    const done = page.getByRole('status').filter({ hasText: 'Внесени са 4 статии за 2025 г.' });
    await expect(done).toContainText('08500');
    await expect(done).toContainText('във файла 5.00, по статиите 4.00');

    // Converted article by article: 4 хил. лв. = 2 045,17 €.
    const balance = page.getByRole('table', { name: 'Счетоводен баланс' });
    await expect(balance.getByRole('row').filter({ hasText: '03413' })).toContainText('2 045,17');
    await expect(balance.getByRole('row').filter({ hasText: '08500' })).toContainText('2 045,17');
    await expect(page.getByText(/2025 г\. е от подадения ГФО/)).toBeVisible();

    await checkThemes(page, context, { 'fs-prior': '/year-end/statements' });

    await page.getByRole('button', { name: 'Махни внесените данни за 2025 г.' }).press('Enter');
    await expect(page.getByText(/2025 г\. е от подадения ГФО/)).toHaveCount(0);
    await expect(balance.getByRole('row').filter({ hasText: '03413' })).not.toContainText(
      '2 045,17',
    );
  });
});
