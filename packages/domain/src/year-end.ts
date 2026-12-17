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

/**
 * Пренос на салдата в новата година (ADR-0042): every position of the old year (account,
 * counterparty, document, cost object, currency) with a balance becomes an opening line of
 * the new year with the same balance. Both years keep their books in the same currency, so
 * nothing is converted or rounded. A currency position keeps its currency balance.
 */
export type CarryPosition<K> = {
  key: K;
  /** Signed debit minus credit, in the ledger currency. */
  balance: string;
  /** The currency of a foreign-currency position (not the ledger currency), else null. */
  currency: string | null;
  /** Signed balance in that currency. */
  currencyBalance: string;
};

export type CarryLine<K> = {
  key: K;
  side: 'D' | 'C';
  amount: string;
  currency: string | null;
  currencyAmount: string | null;
};

export type CarryForward<K> = {
  lines: CarryLine<K>[];
  debit: string;
  credit: string;
  /** Positions with a currency balance but no balance in the ledger currency: a line needs an
   * amount, so they cannot be carried as they are (a revaluation is missing). */
  currencyOnly: K[];
  /** Positions whose currency balance is on the other side of their ledger balance. */
  oppositeSides: K[];
};

export function carryForward<K>(positions: CarryPosition<K>[]): CarryForward<K> {
  let debit = new Decimal(0);
  let credit = new Decimal(0);
  const lines: CarryLine<K>[] = [];
  const currencyOnly: K[] = [];
  const oppositeSides: K[] = [];
  for (const p of positions) {
    const b = new Decimal(p.balance);
    const cur = p.currency ? new Decimal(p.currencyBalance) : new Decimal(0);
    if (b.isZero()) {
      if (!cur.isZero()) currencyOnly.push(p.key);
      continue;
    }
    if (!cur.isZero() && cur.isNegative() !== b.isNegative()) oppositeSides.push(p.key);
    if (b.isNegative()) credit = credit.minus(b);
    else debit = debit.plus(b);
    lines.push({
      key: p.key,
      side: b.isNegative() ? 'C' : 'D',
      amount: b.abs().toFixed(2),
      currency: p.currency,
      currencyAmount: p.currency ? cur.abs().toFixed(2) : null,
    });
  }
  return { lines, debit: debit.toFixed(2), credit: credit.toFixed(2), currencyOnly, oppositeSides };
}
