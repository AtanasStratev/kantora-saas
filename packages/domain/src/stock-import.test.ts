import { describe, expect, it } from 'vitest';
import type { ImportCell } from './import';
import { parseStockWorkbook, STOCK_IMPORT } from './stock-import';

const t = (value: string): ImportCell => ({ type: 'text', value });
const n = (value: string): ImportCell => ({ type: 'number', value });
const sh = (kind: keyof typeof STOCK_IMPORT, rows: (ImportCell | undefined)[][]) => ({
  name: STOCK_IMPORT[kind].sheet,
  rows: [STOCK_IMPORT[kind].columns.map(t), ...rows],
});

describe('parseStockWorkbook', () => {
  it('reads warehouses, items and opening stock; codes typed as numbers stay codes', () => {
    const r = parseStockWorkbook([
      sh('warehouses', [[t('С1'), t('Основен склад')]]),
      sh('items', [
        [n('1001'), t('Стока'), n('30'), t('h87'), n('8471300'), undefined, n('304')],
        [t('M-1'), t('Материал'), t('Материали'), t('KGM'), undefined, t('Суровини'), t('302')],
      ]),
      sh('opening', [[t('С1'), n('1001'), t('2,5'), t('1 250,40')]]),
    ]);
    expect(r.issues).toEqual([]);
    expect(r.warehouses).toEqual([{ row: 2, code: 'С1', name: 'Основен склад' }]);
    expect(r.items).toEqual([
      {
        row: 2,
        code: '1001',
        name: 'Стока',
        inventoryType: '30',
        uomCode: 'H87',
        commodityCode: '08471300',
        productGroup: null,
        account: '304',
      },
      {
        row: 3,
        code: 'M-1',
        name: 'Материал',
        inventoryType: 'Материали',
        uomCode: 'KGM',
        commodityCode: '0',
        productGroup: 'Суровини',
        account: '302',
      },
    ]);
    expect(r.opening).toEqual([
      { row: 2, warehouse: 'С1', item: '1001', quantity: '2.5', value: '1250.40' },
    ]);
  });

  it('lists every problem with sheet and row', () => {
    const r = parseStockWorkbook([
      sh('warehouses', [
        [t('С1'), t('А')],
        [t('С1'), t('Б')],
      ]),
      sh('items', [[t('X'), t(''), t('30'), t('H87'), t('123'), undefined, t('304')]]),
      sh('opening', [[t('С1'), t('X'), t('-1'), t('')]]),
    ]);
    expect(r.issues).toEqual([
      { sheet: 'Складове', row: 3, message: 'Кодът „С1“ се повтаря (първо на ред 2).' },
      { sheet: 'Артикули', row: 2, message: 'Липсва „Наименование“; кодът по КН е 8 цифри или 0.' },
      {
        sheet: 'Начални наличности',
        row: 2,
        message: 'Количеството е положително; липсва „Стойност“.',
      },
    ]);
  });

  it('says which columns are missing, and when there is nothing to import', () => {
    expect(
      parseStockWorkbook([{ name: 'Артикули', rows: [[t('Код'), t('Наименование')]] }]).issues[0],
    ).toEqual({ sheet: 'Артикули', row: 1, message: 'Липсват колони: Вид запас, Мярка, Сметка.' });
    expect(parseStockWorkbook([{ name: 'Друго', rows: [] }]).issues[0]?.message).toMatch(
      /няма данни/,
    );
  });
});
