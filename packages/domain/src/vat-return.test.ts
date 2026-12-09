import { describe, expect, it } from 'vitest';
import { cp1251Unsupported, encodeCp1251 } from './cp1251';
import { purchaseLedgerFields, salesLedgerFields } from './vat-ledger';
import {
  DEKLAR_LAYOUT,
  field,
  FieldError,
  joinRecords,
  NO_CHOICES,
  PURCHASE_LAYOUT,
  record,
  recordLength,
  SALES_LAYOUT,
  vatReturn,
} from './vat-return';

// Amounts are illustrative; formats and formulas are those of ППЗДДС приложение № 12.
describe('windows-1251', () => {
  it('encodes Cyrillic, №, quotes and ASCII; refuses what the encoding does not have', () => {
    expect([...encodeCp1251('Аяё№ A1')]).toEqual([0xc0, 0xff, 0xb8, 0xb9, 0x20, 0x41, 0x31]);
    expect([...encodeCp1251('„“')]).toEqual([0x84, 0x93]);
    expect(cp1251Unsupported('ДДС € ✓ ő')).toEqual(['✓', 'ő']);
    expect(() => encodeCp1251('✓')).toThrow(/U\+2713/);
  });
});

describe('fields (приложение № 12)', () => {
  it('"Символен" is left-aligned, "Цифров" right-aligned, "Дата" dd/mm/yyyy', () => {
    expect(field('250', { kind: 'sym', len: 6 }, 'x')).toBe('250   ');
    expect(field('100.00', { kind: 'num', len: 10 }, 'x')).toBe('    100.00');
    expect(field('-200.00', { kind: 'num', len: 10 }, 'x')).toBe('   -200.00');
    expect(field('2007-12-03', { kind: 'date', len: 10 }, 'x')).toBe('03/12/2007');
    expect(field('', { kind: 'date', len: 10 }, 'x')).toBe('          ');
  });
  it('refuses too long values, control characters and characters outside windows-1251', () => {
    expect(() => field('12345678901', { kind: 'sym', len: 10 }, '02-05')).toThrow(FieldError);
    expect(() => field('a\tb', { kind: 'sym', len: 10 }, 'x')).toThrow(/управляващ/);
    expect(() => field('✓', { kind: 'sym', len: 10 }, 'x')).toThrow(/windows-1251/);
    expect(() => field('1,00', { kind: 'num', len: 10 }, 'x')).toThrow(/не е число/);
  });
  it('record lengths are the sums of the field lengths of the tables', () => {
    // DEKLAR: 15+50+6+50+15+15 + 29 cells × 15 + cell 33 (4)
    expect(recordLength(DEKLAR_LAYOUT)).toBe(151 + 29 * 15 + 4);
    // PRODAGBI: 15+6+4+15+2+20+10+15+50+30 + 17 × 15 + 2
    expect(recordLength(SALES_LAYOUT)).toBe(167 + 17 * 15 + 2);
    // POKUPKI: same header + 7 × 15 + 2
    expect(recordLength(PURCHASE_LAYOUT)).toBe(167 + 7 * 15 + 2);
    const r = record(SALES_LAYOUT, { '02-00': 'BG123', '02-01': '202612', '02-10': '100.00' });
    expect(r).toHaveLength(recordLength(SALES_LAYOUT));
    expect(r.slice(0, 21)).toBe('BG123          202612');
    expect(joinRecords(['a', 'b'])).toBe('a\r\nb');
  });
});

describe('vatReturn', () => {
  const sales = salesLedgerFields('invoice', [
    { treatment: 'domestic_20', net: '1000.00', vat: '200.00' },
    { treatment: 'exempt', net: '50.00', vat: '0.00' },
  ]);
  const purchases = purchaseLedgerFields('invoice', [
    { treatment: 'full_credit', net: '300.00', vat: '60.00' },
    { treatment: 'partial_credit', net: '100.00', vat: '20.00' },
  ]);

  it('cells from the ledgers; credit = 41 + 42 × 33 + 43; tax payable', () => {
    const r = vatReturn(sales, purchases, { ...NO_CHOICES, coefficient: '0.55' });
    expect(r.problems).toEqual([]);
    expect([
      r.cells['01-01'],
      r.cells['01-20'],
      r.cells['01-19'],
      r.cells['01-41'],
      r.cells['01-42'],
    ]).toEqual(['1000.00', '200.00', '50.00', '60.00', '20.00']);
    // 60 + 20 × 0.55 = 71.00; 200 − 71 = 129.00 payable, all of it paid (cell 71)
    expect([r.cells['01-40'], r.cells['01-50'], r.cells['01-60'], r.cells['01-71']]).toEqual([
      '71.00',
      '129.00',
      '0.00',
      '129.00',
    ]);
  });

  it('a refund when the credit is larger; the choices are bounded by cells 50 and 60', () => {
    const big = purchaseLedgerFields('invoice', [
      { treatment: 'full_credit', net: '2000.00', vat: '400.00' },
    ]);
    const r = vatReturn(sales, big, NO_CHOICES);
    expect([r.cells['01-50'], r.cells['01-60']]).toEqual(['0.00', '200.00']);
    expect(vatReturn(sales, big, { ...NO_CHOICES, refund80: '250.00' }).problems).toEqual([
      'Кл. 80–82 заедно не надвишават сумата за възстановяване (кл. 60).',
    ]);
    expect(vatReturn(sales, purchases, { ...NO_CHOICES, coefficient: '1.5' }).problems[0]).toMatch(
      /Коефициентът/,
    );
  });

  it('the DEKLAR record carries every cell in the table order', () => {
    const r = vatReturn(sales, purchases, NO_CHOICES);
    const rec = record(DEKLAR_LAYOUT, {
      '00-01': 'BG000000000',
      '00-02': 'Тест ООД',
      '00-03': '202612',
      '00-04': 'Иван Иванов',
      '00-05': '1',
      '00-06': '1',
      ...r.cells,
    });
    expect(rec).toHaveLength(recordLength(DEKLAR_LAYOUT));
    expect(rec.slice(151, 166)).toBe('        1000.00'); // 01-01 right after the header
  });
});
