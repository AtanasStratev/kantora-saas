import Decimal from 'decimal.js';

/**
 * Равняване на банкова сметка (docs/phase4-plan.md step 10, ADR-0028). On the closing date
 * of a statement:
 *
 *   balance in the books + statement lines not yet posted = closing balance of the bank
 *
 * The lines not yet posted are in the bank but not in the books; anything else that
 * differs (an entry on the bank account that is not in any statement, a missing
 * statement, a wrong closing balance typed) shows as the difference.
 */
export type BankReconciliationInput = {
  /** Balance of the bank's ledger account on the date (Дт − Кт). */
  ledger: string;
  /** Sum of the signed amounts of the lines not yet posted, up to the date. */
  unposted: string;
  /** The bank's closing balance on the date, from the statement. */
  closing: string;
};

export type BankReconciliation = {
  ledger: string;
  unposted: string;
  expected: string;
  closing: string;
  /** closing − expected. */
  difference: string;
  ok: boolean;
};

export function reconcileBank(r: BankReconciliationInput): BankReconciliation {
  const expected = new Decimal(r.ledger).plus(r.unposted);
  const difference = new Decimal(r.closing).minus(expected);
  return {
    ledger: new Decimal(r.ledger).toFixed(2),
    unposted: new Decimal(r.unposted).toFixed(2),
    expected: expected.toFixed(2),
    closing: new Decimal(r.closing).toFixed(2),
    difference: difference.toFixed(2),
    ok: difference.isZero(),
  };
}
