import Decimal from 'decimal.js';
import { describe, expect, it } from 'vitest';
import { carryForward, closingEntry } from './year-end';

describe('closing of revenue and expense accounts', () => {
  it('a profit: every position to zero, the net credited to the result', () => {
    const e = closingEntry([
      { key: '702', balance: '-10000.00' },
      { key: '602', balance: '3500.50' },
      { key: '603', balance: '1200.00' },
      { key: '609', balance: '0' },
    ]);
    expect(e.lines).toEqual([
      { key: '702', amount: '10000.00', side: 'D' },
      { key: '602', amount: '3500.50', side: 'C' },
      { key: '603', amount: '1200.00', side: 'C' },
    ]);
    expect(e.result).toEqual({ amount: '5299.50', side: 'C' });
    expect([e.profit, e.revenue, e.expense]).toEqual(['5299.50', '10000.00', '4700.50']);
  });

  it('a loss is debited to the result; nothing to close gives no result line', () => {
    const loss = closingEntry([
      { key: '702', balance: '-100.00' },
      { key: '602', balance: '250.25' },
    ]);
    expect(loss.result).toEqual({ amount: '150.25', side: 'D' });
    expect(loss.profit).toBe('-150.25');
    const even = closingEntry([
      { key: '702', balance: '-100.00' },
      { key: '602', balance: '100.00' },
    ]);
    expect(even.result).toBeNull();
    expect(even.lines).toHaveLength(2);
    expect(closingEntry([]).lines).toEqual([]);
  });

  it('Dt = Кт in the entry', () => {
    const e = closingEntry([
      { key: 'a', balance: '-0.01' },
      { key: 'b', balance: '7.77' },
      { key: 'c', balance: '-3.33' },
    ]);
    const sum = (side: 'D' | 'C') =>
      [...e.lines, ...(e.result ? [e.result] : [])]
        .filter((l) => l.side === side)
        .reduce((s, l) => s.plus(l.amount), new Decimal(0))
        .toFixed(2);
    expect(sum('D')).toBe(sum('C'));
  });
});

describe('carryForward', () => {
  it('carries every position with its balance; Dt = Кт when the old year balances', () => {
    const r = carryForward([
      { key: '501', balance: '5765.44', currency: null, currencyBalance: '0' },
      { key: '101', balance: '-2000.00', currency: null, currencyBalance: '0' },
      { key: '123', balance: '-3765.44', currency: null, currencyBalance: '0' },
      { key: '702', balance: '0.00', currency: null, currencyBalance: '0' },
    ]);
    expect(r.lines).toEqual([
      { key: '501', side: 'D', amount: '5765.44', currency: null, currencyAmount: null },
      { key: '101', side: 'C', amount: '2000.00', currency: null, currencyAmount: null },
      { key: '123', side: 'C', amount: '3765.44', currency: null, currencyAmount: null },
    ]);
    expect(r.debit).toBe('5765.44');
    expect(r.credit).toBe('5765.44');
    expect(r.currencyOnly).toEqual([]);
  });

  it('keeps the currency balance; flags currency positions it cannot carry', () => {
    const r = carryForward([
      { key: 'usd', balance: '920.10', currency: 'USD', currencyBalance: '1000.00' },
      { key: 'gbp', balance: '0.00', currency: 'GBP', currencyBalance: '15.00' },
      { key: 'chf', balance: '10.00', currency: 'CHF', currencyBalance: '-2.00' },
    ]);
    expect(r.lines[0]).toEqual({
      key: 'usd',
      side: 'D',
      amount: '920.10',
      currency: 'USD',
      currencyAmount: '1000.00',
    });
    expect(r.currencyOnly).toEqual(['gbp']);
    expect(r.oppositeSides).toEqual(['chf']);
  });
});
