import Decimal from 'decimal.js';

/**
 * Reconciliation of a VAT ledger with the turnover of its VAT account for a month
 * (docs/phase3-plan.md step 10, ADR-0022). Amounts are signed the way the account grows:
 * the output VAT account by credit − debit, the input VAT account by debit − credit.
 *
 *   difference = account turnover − ledger VAT
 *
 * and every part of the difference is explained by a document or an entry. What is left
 * (`unexplained`) is zero when the books and the ledger agree line by line.
 */
export type ReconDocument = {
  number: string;
  /** The document is in this month's ledger. */
  inLedger: boolean;
  /** Its journal entry is in this month. */
  entryInPeriod: boolean;
  /** YYYY-MM-DD: the ledger month, for the message. */
  ledgerMonth: string;
  /** The document's VAT in the ledger columns compared (0 when not in this ledger). */
  ledgerVat: string;
  /** The document's entry on the VAT account (0 when the entry is in another month). */
  accountVat: string;
  /** VAT of lines without a right to tax credit (purchases): not in 03-41/03-42. */
  noCreditVat: string;
};
export type ReconOtherLine = {
  entryNumber: number;
  date: string;
  description: string;
  amount: string;
  /** Number of the VAT document whose entry this one reverses (сторно), if any. */
  reversesDocument: string | null;
};
export type ReconItem = { reason: string; ref: string; amount: string };
export type VatReconciliation = {
  ledgerVat: string;
  accountTurnover: string;
  difference: string;
  items: ReconItem[];
  unexplained: string;
};

const monthLabel = (m: string) => `${m.slice(5, 7)}.${m.slice(0, 4)}`;

export function reconcileVat(
  ledgerVat: string,
  accountTurnover: string,
  documents: readonly ReconDocument[],
  other: readonly ReconOtherLine[],
): VatReconciliation {
  const items: ReconItem[] = [];
  for (const d of documents) {
    const ref = `Документ № ${d.number}`;
    if (d.entryInPeriod && !d.inLedger) {
      if (!new Decimal(d.accountVat).isZero()) {
        items.push({
          reason: `осчетоводен този месец, в дневника за ${monthLabel(d.ledgerMonth)}`,
          ref,
          amount: new Decimal(d.accountVat).toFixed(2),
        });
      }
      continue;
    }
    if (d.inLedger && !d.entryInPeriod) {
      if (!new Decimal(d.ledgerVat).isZero()) {
        items.push({
          reason: 'в дневника този месец, осчетоводен в друг период',
          ref,
          amount: new Decimal(d.ledgerVat).neg().toFixed(2),
        });
      }
      continue;
    }
    const diff = new Decimal(d.accountVat).minus(d.ledgerVat);
    if (diff.isZero()) continue;
    const noCredit = new Decimal(d.noCreditVat);
    if (!noCredit.isZero() && diff.equals(noCredit)) {
      items.push({
        reason: 'ДДС без право на данъчен кредит, отнесен по сметката за ДДС',
        ref,
        amount: diff.toFixed(2),
      });
    } else {
      items.push({
        reason: 'ДДС по сметката е различен от ДДС в дневника',
        ref,
        amount: diff.toFixed(2),
      });
    }
  }
  for (const l of other) {
    if (new Decimal(l.amount).isZero()) continue;
    items.push({
      reason: l.reversesDocument
        ? `сторно на статията на документ № ${l.reversesDocument} (документът е в дневника)`
        : 'статия без документ по ДДС',
      ref: `Статия № ${l.entryNumber}${l.description ? ` „${l.description}“` : ''}`,
      amount: new Decimal(l.amount).toFixed(2),
    });
  }
  const difference = new Decimal(accountTurnover).minus(ledgerVat);
  const explained = items.reduce((s, i) => s.plus(i.amount), new Decimal(0));
  return {
    ledgerVat: new Decimal(ledgerVat).toFixed(2),
    accountTurnover: new Decimal(accountTurnover).toFixed(2),
    difference: difference.toFixed(2),
    items,
    unexplained: difference.minus(explained).toFixed(2),
  };
}
