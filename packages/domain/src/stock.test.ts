import { describe, expect, it } from 'vitest';
import { STOCK_MOVEMENT_TYPES, stockSummary, valueStock, type StockLine } from './stock';

let n = 0;
const line = (
  p: Partial<StockLine> & Pick<StockLine, 'date' | 'direction' | 'quantity'>,
): StockLine => ({
  ref: `r${++n}`,
  seq: n,
  lineNo: 1,
  itemId: 'A',
  warehouseId: 'W1',
  ...p,
});

// Receipts 10 × 2,00 and 10 × 3,00, then an issue of 15.
const history = () => {
  n = 0;
  return [
    line({ date: '2026-12-01', direction: 'in', quantity: '10', value: '20.00' }),
    line({ date: '2026-12-02', direction: 'in', quantity: '10', value: '30.00' }),
    line({ date: '2026-12-03', direction: 'out', quantity: '15' }),
  ];
};

describe('valueStock', () => {
  it('FIFO issues the oldest receipt first (СС 2, т. 9.2, а)', () => {
    const r = valueStock('fifo', history());
    // 10 × 2,00 + 5 × 3,00 = 35,00; left 5 × 3,00 = 15,00.
    expect(r.lines.map((l) => l.value)).toEqual(['20.00', '30.00', '35.00']);
    expect(r.balances).toEqual([
      { itemId: 'A', warehouseId: 'W1', quantity: '5.000000', value: '15.00' },
    ]);
    expect(r.problem).toBeNull();
  });

  it('weighted average after each receipt (СС 2, т. 9.2, б)', () => {
    const r = valueStock('weighted_average', history());
    // 50,00 / 20 = 2,50 each; 15 × 2,50 = 37,50; left 12,50.
    expect(r.lines.map((l) => l.value)).toEqual(['20.00', '30.00', '37.50']);
    expect(r.balances[0]).toMatchObject({ quantity: '5.000000', value: '12.50' });
  });

  it('the average moves with every receipt', () => {
    n = 0;
    const r = valueStock('weighted_average', [
      line({ date: '2026-12-01', direction: 'in', quantity: '3', value: '10.00' }),
      line({ date: '2026-12-02', direction: 'out', quantity: '1' }), // 10/3 = 3,333… → 3,33
      line({ date: '2026-12-03', direction: 'in', quantity: '1', value: '5.00' }), // 6,67 + 5 = 11,67 for 3
      line({ date: '2026-12-04', direction: 'out', quantity: '2' }), // 11,67 × 2/3 = 7,78
      line({ date: '2026-12-05', direction: 'out', quantity: '1' }), // the rest: 3,89
    ]);
    expect(r.lines.map((l) => l.value)).toEqual(['10.00', '3.33', '5.00', '7.78', '3.89']);
    expect(r.balances[0]).toMatchObject({ quantity: '0.000000', value: '0.00' });
  });

  it('an issue of the whole stock takes the whole value: no cent is left behind', () => {
    n = 0;
    const r = valueStock('weighted_average', [
      line({ date: '2026-12-01', direction: 'in', quantity: '3', value: '10.00' }),
      line({ date: '2026-12-02', direction: 'out', quantity: '1' }),
      line({ date: '2026-12-02', direction: 'out', quantity: '1' }),
      line({ date: '2026-12-02', direction: 'out', quantity: '1' }),
    ]);
    // 3,33 + 3,34 (6,67 × 1/2 = 3,335 → 3,34) + 3,33 = 10,00
    expect(r.lines.slice(1).map((l) => l.value)).toEqual(['3.33', '3.34', '3.33']);
  });

  it('orders by date, opening first, then movement number', () => {
    n = 0;
    const lines = [
      line({ date: '2026-12-05', direction: 'out', quantity: '4' }),
      line({ date: '2026-12-01', direction: 'in', quantity: '2', value: '8.00' }),
      line({ date: '2026-12-01', direction: 'opening', quantity: '2', value: '2.00' }),
    ];
    const r = valueStock('fifo', lines);
    expect(r.problem).toBeNull();
    expect(r.lines.map((l) => [l.ref, l.value])).toEqual([
      ['r3', '2.00'],
      ['r2', '8.00'],
      ['r1', '10.00'],
    ]);
  });

  it('refuses to issue more than the stock and says how much there is', () => {
    n = 0;
    const r = valueStock('fifo', [
      line({ date: '2026-12-01', direction: 'in', quantity: '2.5', value: '5.00' }),
      line({ date: '2026-12-02', direction: 'out', quantity: '3' }),
    ]);
    expect(r.problem).toEqual({
      ref: 'r2',
      message: 'Наличността към 2026-12-02 е 2,5, а се изписват 3.',
    });
  });

  it('a transfer moves quantity and value to the other warehouse', () => {
    n = 0;
    const r = valueStock('fifo', [
      line({ date: '2026-12-01', direction: 'in', quantity: '10', value: '20.00' }),
      line({ date: '2026-12-02', direction: 'in', quantity: '10', value: '30.00' }),
      line({ date: '2026-12-03', direction: 'transfer', quantity: '12', toWarehouseId: 'W2' }),
      line({ date: '2026-12-04', direction: 'out', quantity: '1', warehouseId: 'W2' }),
    ]);
    // Transfer: 20 + 2 × 3 = 26,00, in W2 as two layers (10 × 2,00; 2 × 3,00); W2 issues 2,00.
    expect(r.lines.map((l) => l.value)).toEqual(['20.00', '30.00', '26.00', '2.00']);
    expect(r.balances).toEqual([
      { itemId: 'A', warehouseId: 'W1', quantity: '8.000000', value: '24.00' },
      { itemId: 'A', warehouseId: 'W2', quantity: '11.000000', value: '24.00' },
    ]);
  });
});

describe('stockSummary', () => {
  it('opening, receipts, issues and closing for a month', () => {
    n = 0;
    const lines = [
      line({ date: '2026-11-20', direction: 'in', quantity: '10', value: '20.00' }),
      line({ date: '2026-12-02', direction: 'in', quantity: '10', value: '30.00' }),
      line({ date: '2026-12-03', direction: 'out', quantity: '15' }),
      line({ date: '2027-01-05', direction: 'out', quantity: '1' }),
    ];
    const v = valueStock('fifo', lines);
    expect(stockSummary(lines, v.lines, '2026-12-01', '2026-12-31')).toEqual([
      {
        itemId: 'A',
        warehouseId: 'W1',
        openingQty: '10.000000',
        openingValue: '20.00',
        inQty: '10.000000',
        inValue: '30.00',
        outQty: '15.000000',
        outValue: '35.00',
        closingQty: '5.000000',
        closingValue: '15.00',
      },
    ]);
  });
});

describe('STOCK_MOVEMENT_TYPES', () => {
  it('uses distinct NRA codes', () => {
    const codes = STOCK_MOVEMENT_TYPES.map((t) => t.code);
    expect(new Set(codes).size).toBe(codes.length);
  });
});
