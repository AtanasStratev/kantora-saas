import { describe, expect, it } from 'vitest';
import { ASSET_IMPORT_COLUMNS, parseAssetWorkbook } from './asset-import';
import type { ImportCell } from './import';

const t = (value: string): ImportCell => ({ type: 'text', value });
const n = (value: string): ImportCell => ({ type: 'number', value });
const sheet = (rows: (ImportCell | undefined)[][]) => [
  { name: 'Активи', rows: [ASSET_IMPORT_COLUMNS.map(t), ...rows] },
];

describe('the "Активи" sheet (step 8)', () => {
  it('reads an asset: Excel dates and numbers, Bulgarian amounts, roman category', () => {
    const r = parseAssetWorkbook(
      sheet([
        [
          t('7'),
          t('Лаптоп'),
          t('Компютри'),
          n('45000'), // 15.03.2023
          t('20.03.2023'),
          t('2 400,00'),
          undefined,
          n('36'),
          t('IV'),
          undefined,
          t('Ф-15'),
          n('2266.67'),
          t('1 400,00'),
        ],
      ]),
    );
    expect(r.issues).toEqual([]);
    expect(r.assets).toEqual([
      {
        row: 2,
        inventoryNo: '7',
        name: 'Лаптоп',
        group: 'Компютри',
        acquisitionDate: '2023-03-15',
        putInUseDate: '2023-03-20',
        cost: '2400.00',
        residualValue: '0.00',
        usefulLifeMonths: 36,
        taxCategory: 4,
        taxRate: null,
        document: 'Ф-15',
        accumulated: '2266.67',
        taxAccumulated: '1400.00',
      },
    ]);
  });

  it('defaults: empty category and life are the group’s; "без" is no tax category', () => {
    const r = parseAssetWorkbook(
      sheet([
        [t('1'), t('Бюро'), t('Обзавеждане'), t('01.02.2024'), undefined, n('900')],
        [
          t('2'),
          t('Стол'),
          t('Обзавеждане'),
          t('01.02.2024'),
          undefined,
          n('300'),
          undefined,
          undefined,
          t('без'),
        ],
      ]),
    );
    expect(r.assets.map((a) => [a.taxCategory, a.usefulLifeMonths, a.accumulated])).toEqual([
      ['group', null, null],
      [null, null, null],
    ]);
  });

  it('every problem of a row in one message, with the row as Excel shows it', () => {
    const r = parseAssetWorkbook(
      sheet([
        [t('1'), t('Бюро'), t('Обзавеждане'), t('01.02.2024'), undefined, n('900')],
        [
          t('1'),
          t(''),
          t('Обзавеждане'),
          t('32.01.2024'),
          undefined,
          t('-5'),
          undefined,
          t('0'),
          t('VIII'),
        ],
      ]),
    );
    expect(r.issues).toHaveLength(1);
    expect(r.issues[0]).toMatchObject({ sheet: 'Активи', row: 3 });
    for (const part of [
      'Липсва „Наименование“',
      'Дата на придобиване: неразпозната дата',
      'Отчетна стойност: отрицателна сума',
      'полезният живот е цяло число',
      'данъчната категория е от I до VII',
      'инвентарният номер „1“ се повтаря (първо на ред 2)',
    ]) {
      expect(r.issues[0]?.message).toContain(part);
    }
  });

  it('a file without the sheet or without the required columns', () => {
    expect(parseAssetWorkbook([{ name: 'Друго', rows: [] }]).issues[0]?.message).toBe(
      'Във файла няма лист „Активи“.',
    );
    expect(
      parseAssetWorkbook([{ name: 'активи', rows: [[t('Инв. №'), t('Наименование')]] }]).issues[0]
        ?.message,
    ).toBe('Липсват колони: Група, Дата на придобиване, Отчетна стойност.');
  });
});
