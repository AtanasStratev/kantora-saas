import { describe, expect, it } from 'vitest';
import { cashBook, cashOrderLines, cashOrderProblems, type CashBookLine } from './cash';

// Illustrative amounts and names.
const line = (
  date: string,
  n: number,
  side: 'D' | 'C',
  amount: string,
  order = true,
): CashBookLine => ({
  date,
  entryNumber: n,
  description: `Статия ${n}`,
  side,
  amount,
  order: order
    ? {
        kind: side === 'D' ? 'receipt' : 'payment',
        number: n,
        person: 'Иван Иванов',
        annulment: false,
      }
    : null,
});

describe('cash orders', () => {
  it('a receipt debits the cash account, a payment credits it', () => {
    expect(cashOrderLines('receipt', 'cash', 'x', '100')).toEqual([
      { accountId: 'cash', side: 'D', amount: '100.00', cash: true },
      { accountId: 'x', side: 'C', amount: '100.00', cash: false },
    ]);
    expect(cashOrderLines('payment', 'cash', 'x', '5.5').map((l) => [l.accountId, l.side])).toEqual(
      [
        ['x', 'D'],
        ['cash', 'C'],
      ],
    );
  });
  it('checks the amount, the date, the person and the basis', () => {
    expect(
      cashOrderProblems({
        kind: 'payment',
        orderDate: '2026-12-01',
        personName: ' ',
        basis: '',
        amount: '0',
      }),
    ).toEqual([
      'Сумата е положително число с до 2 знака след точката.',
      'Въведете на кого е платена сумата.',
      'Въведете основанието.',
    ]);
    expect(
      cashOrderProblems({
        kind: 'receipt',
        orderDate: '2026-12-01',
        personName: 'И',
        basis: 'Аванс',
        amount: '1.234',
      }),
    ).toHaveLength(1);
  });
});

describe('cash book', () => {
  it('day by day from the opening balance; the closing is the account balance', () => {
    const b = cashBook('100.00', [
      line('2026-12-02', 3, 'C', '30.00'),
      line('2026-12-01', 1, 'D', '50.00'),
      line('2026-12-01', 2, 'C', '20.00', false),
    ]);
    expect(b.days.map((d) => [d.date, d.opening, d.receipts, d.payments, d.closing])).toEqual([
      ['2026-12-01', '100.00', '50.00', '20.00', '130.00'],
      ['2026-12-02', '130.00', '0.00', '30.00', '100.00'],
    ]);
    expect([b.receipts, b.payments, b.closing, b.withoutOrder, b.lowest]).toEqual([
      '50.00',
      '50.00', // 20 + 30
      '100.00',
      1,
      '100.00',
    ]);
  });
  it('an annulled payment stays a payment, with a minus; the balance is unchanged', () => {
    const ann: CashBookLine = {
      ...line('2026-12-02', 9, 'D', '30.00'),
      order: { kind: 'payment', number: 3, person: 'Иван Иванов', annulment: true },
    };
    const b = cashBook('100.00', [line('2026-12-01', 3, 'C', '30.00'), ann]);
    expect([b.receipts, b.payments, b.closing]).toEqual(['0.00', '0.00', '100.00']);
  });
  it('shows the lowest balance, so a negative cash balance is visible', () => {
    expect(cashBook('0', [line('2026-12-01', 1, 'C', '10.00')]).lowest).toBe('-10.00');
  });
});
