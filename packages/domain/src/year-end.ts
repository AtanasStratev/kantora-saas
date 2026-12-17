import Decimal from 'decimal.js';

/**
 * Годишно приключване на приходите и разходите (ADR-0038): every position of the marked
 * accounts is brought to zero and the net goes to the result account. Balances are signed
 * debit minus credit, in the ledger currency, already in cents (sums of posted lines), so
 * nothing is rounded here.
 */
export type ClosingPosition<K> = { key: K; balance: string };

export type ClosingEntry<K> = {
  /** One line per position with a balance: the balance with the opposite sign. */
  lines: { key: K; amount: string; side: 'D' | 'C' }[];
  /** The result account line: Кт for a profit, Дт for a loss; null when the net is zero. */
  result: { amount: string; side: 'D' | 'C' } | null;
  /** Profit (positive) or loss (negative) of the year: credit balances minus debit ones. */
  profit: string;
  revenue: string;
  expense: string;
};

export function closingEntry<K>(positions: ClosingPosition<K>[]): ClosingEntry<K> {
  let net = new Decimal(0);
  let revenue = new Decimal(0);
  let expense = new Decimal(0);
  const lines: ClosingEntry<K>['lines'] = [];
  for (const p of positions) {
    const b = new Decimal(p.balance);
    if (b.isZero()) continue;
    net = net.plus(b);
    if (b.isNegative()) revenue = revenue.minus(b);
    else expense = expense.plus(b);
    lines.push({ key: p.key, amount: b.abs().toFixed(2), side: b.isNegative() ? 'D' : 'C' });
  }
  return {
    lines,
    result: net.isZero()
      ? null
      : { amount: net.abs().toFixed(2), side: net.isNegative() ? 'C' : 'D' },
    profit: net.negated().toFixed(2),
    revenue: revenue.toFixed(2),
    expense: expense.toFixed(2),
  };
}
