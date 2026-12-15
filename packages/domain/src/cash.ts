import Decimal from 'decimal.js';

/**
 * Каса (docs/phase4-plan.md step 4, ADR-0025): cash orders and the cash book. Pure rules
 * only. A cash order is a primary document by ЗСч чл. 6, ал. 3 (only the company's own
 * activity): name and number in Arabic digits, date, company, subject and amount, the
 * compiler's name. Wrong orders are annulled and new ones issued (ЗСч чл. 8).
 */
export type CashKind = 'receipt' | 'payment';

export const CASH_ORDER_TITLE: Record<CashKind, string> = {
  receipt: 'Приходен касов ордер',
  payment: 'Разходен касов ордер',
};

export type CashOrderInput = {
  kind: CashKind;
  orderDate: string;
  personName: string;
  basis: string;
  amount: string;
};

const MONEY = /^\d{1,15}(\.\d{1,2})?$/;

export function cashOrderProblems(o: CashOrderInput): string[] {
  const p: string[] = [];
  if (!MONEY.test(o.amount) || new Decimal(o.amount).lte(0)) {
    p.push('Сумата е положително число с до 2 знака след точката.');
  }
  if (!/^\d{4}-\d{2}-\d{2}$/.test(o.orderDate)) p.push('Въведете дата.');
  if (!o.personName.trim()) {
    p.push(
      o.kind === 'receipt'
        ? 'Въведете от кого е получена сумата.'
        : 'Въведете на кого е платена сумата.',
    );
  }
  if (!o.basis.trim()) p.push('Въведете основанието.');
  return p;
}

export type CashPostingLine = { accountId: string; side: 'D' | 'C'; amount: string; cash: boolean };

/** Receipt: Дт каса / Кт кореспондираща сметка; payment: the other way round. */
export function cashOrderLines(
  kind: CashKind,
  cashAccountId: string,
  contraAccountId: string,
  amount: string,
): CashPostingLine[] {
  const a = new Decimal(amount).toFixed(2);
  const cash = { accountId: cashAccountId, amount: a, cash: true };
  const contra = { accountId: contraAccountId, amount: a, cash: false };
  return kind === 'receipt'
    ? [
        { ...cash, side: 'D' },
        { ...contra, side: 'C' },
      ]
    : [
        { ...contra, side: 'D' },
        { ...cash, side: 'C' },
      ];
}

export type CashBookLine = {
  date: string;
  entryNumber: number;
  description: string;
  side: 'D' | 'C';
  amount: string;
  /** The cash order the entry belongs to (also its annulment), or null. */
  order: { kind: CashKind; number: number; person: string; annulment: boolean } | null;
};
export type CashBookDay = {
  date: string;
  opening: string;
  receipts: string;
  payments: string;
  closing: string;
  lines: CashBookLine[];
};
export type CashBook = {
  opening: string;
  receipts: string;
  payments: string;
  closing: string;
  days: CashBookDay[];
  /** Entries on the cash account with no cash order: shown so the accountant can check. */
  withoutOrder: number;
  /** The lowest end-of-day balance; below zero means the books are wrong. */
  lowest: string;
};

/**
 * The column of a line in the cash book. An annulment stays in the column of the order it
 * annuls, with a minus (the reversal swaps the sides in the account, but in the book an
 * annulled payment must not look like a receipt). Other lines go by their side.
 */
export function cashColumn(l: CashBookLine): { column: 'receipts' | 'payments'; amount: string } {
  const a = new Decimal(l.amount);
  if (l.order?.annulment) {
    return l.order.kind === 'receipt'
      ? { column: 'receipts', amount: a.neg().toFixed(2) }
      : { column: 'payments', amount: a.neg().toFixed(2) };
  }
  return l.side === 'D'
    ? { column: 'receipts', amount: a.toFixed(2) }
    : { column: 'payments', amount: a.toFixed(2) };
}

/**
 * The cash book: every posted line of the cash account, day by day, from the opening
 * balance. It is the account itself, so its closing balance equals the account's.
 */
export function cashBook(opening: string, lines: readonly CashBookLine[]): CashBook {
  const sorted = [...lines].sort((a, b) =>
    a.date === b.date ? a.entryNumber - b.entryNumber : a.date < b.date ? -1 : 1,
  );
  const days: CashBookDay[] = [];
  let bal = new Decimal(opening);
  let lowest = bal;
  let rIn = new Decimal(0);
  let rOut = new Decimal(0);
  for (const l of sorted) {
    let day = days.at(-1);
    if (!day || day.date !== l.date) {
      day = {
        date: l.date,
        opening: bal.toFixed(2),
        receipts: '0.00',
        payments: '0.00',
        closing: '',
        lines: [],
      };
      days.push(day);
    }
    day.lines.push(l);
    const col = cashColumn(l);
    if (col.column === 'receipts') {
      day.receipts = new Decimal(day.receipts).plus(col.amount).toFixed(2);
      rIn = rIn.plus(col.amount);
    } else {
      day.payments = new Decimal(day.payments).plus(col.amount).toFixed(2);
      rOut = rOut.plus(col.amount);
    }
    bal = l.side === 'D' ? bal.plus(l.amount) : bal.minus(l.amount);
    day.closing = bal.toFixed(2);
  }
  for (const d of days) if (new Decimal(d.closing).lt(lowest)) lowest = new Decimal(d.closing);
  return {
    opening: new Decimal(opening).toFixed(2),
    receipts: rIn.toFixed(2),
    payments: rOut.toFixed(2),
    closing: bal.toFixed(2),
    days,
    withoutOrder: sorted.filter((l) => !l.order).length,
    lowest: lowest.toFixed(2),
  };
}
