import Decimal from 'decimal.js';
import { convertBgnToEur, roundHalfUp } from './rounding';

/**
 * Данъчен финансов резултат и корпоративен данък за година (ЗКПО, чл. 18–24, 20, 70–72,
 * § 48 ПЗР на ЗИД ДВ бр. 110/2026; ADR-0039). All amounts are in the currency of the year.
 * The rates and terms come from legal_parameter, never from here.
 */
export type TaxAdjustment = { direction: 'increase' | 'decrease'; amount: string };

/** A loss of an earlier year with what is left of it, in the currency of this year. */
export type OpenLoss = { year: number; remaining: string };

export type CorporateTaxInput = {
  year: number;
  /** Accounting result before tax: profit positive, loss negative. */
  accountingResult: string;
  adjustments: TaxAdjustment[];
  losses: OpenLoss[];
  /** tax_loss_carry_years valid in the given year. */
  carryYears: (year: number) => number;
  /** tax_loss_offset_percent of this year. */
  offsetPercent: string;
  /** corporate_tax_rate of this year. */
  ratePercent: string;
};

export type CorporateTax = {
  increases: string;
  decreases: string;
  /** Tax result before the deduction of losses (чл. 22). */
  beforeLoss: string;
  /** The most that may be deducted this year (чл. 71, ал. 1), or "0.00". */
  lossCap: string;
  /** Losses deducted, oldest first (чл. 72). */
  lossDeducted: { year: number; amount: string }[];
  lossDeductedTotal: string;
  /** Tax result after the deduction: profit (чл. 18, ал. 2) or loss (ал. 3). */
  taxResult: string;
  tax: string;
  /** The loss of this year that may be carried forward (чл. 70), or "0.00". */
  newLoss: string;
  /** Losses still open but past their term this year. */
  expired: OpenLoss[];
};

/**
 * Is a loss of `lossYear` still deductible in `year`? Every year in between must be within
 * the term valid in that year: a loss past the old 5-year term before 2027 is not revived
 * by the 10-year term (§ 48, ал. 1: only losses not yet past their term on 31.12.2026).
 */
export function lossUsableIn(lossYear: number, year: number, carryYears: (y: number) => number) {
  if (year <= lossYear) return false;
  for (let t = lossYear + 1; t <= year; t++) if (t - lossYear > carryYears(t)) return false;
  return true;
}

export function corporateTax(i: CorporateTaxInput): CorporateTax {
  let inc = new Decimal(0);
  let dec = new Decimal(0);
  for (const a of i.adjustments) {
    if (a.direction === 'increase') inc = inc.plus(a.amount);
    else dec = dec.plus(a.amount);
  }
  const before = new Decimal(i.accountingResult).plus(inc).minus(dec);
  const open = [...i.losses]
    .filter((l) => new Decimal(l.remaining).gt(0))
    .sort((a, b) => a.year - b.year);
  const usable = open.filter((l) => lossUsableIn(l.year, i.year, i.carryYears));
  const expired = open.filter((l) => !lossUsableIn(l.year, i.year, i.carryYears));
  const cap = before.gt(0) ? roundHalfUp(before.times(i.offsetPercent).div(100)) : new Decimal(0);
  let left = cap;
  const deducted: CorporateTax['lossDeducted'] = [];
  for (const l of usable) {
    if (left.lte(0)) break;
    const take = Decimal.min(left, l.remaining);
    deducted.push({ year: l.year, amount: take.toFixed(2) });
    left = left.minus(take);
  }
  const total = cap.minus(left);
  const result = before.minus(total);
  const tax = result.gt(0) ? roundHalfUp(result.times(i.ratePercent).div(100)) : new Decimal(0);
  return {
    increases: inc.toFixed(2),
    decreases: dec.toFixed(2),
    beforeLoss: before.toFixed(2),
    lossCap: cap.toFixed(2),
    lossDeducted: deducted,
    lossDeductedTotal: total.toFixed(2),
    taxResult: result.toFixed(2),
    tax: tax.toFixed(2),
    newLoss: result.lt(0) ? result.negated().toFixed(2) : '0.00',
    expired: expired.map((l) => ({ year: l.year, remaining: new Decimal(l.remaining).toFixed(2) })),
  };
}

/**
 * What is left of a loss in the currency of `target`: the loss and its deductions may be
 * in leva (years up to 2025) and in euro. The leva part is converted once (ЗВЕРБ, чл. 12–13).
 */
export function lossRemaining(
  parts: { currency: 'BGN' | 'EUR'; amount: string }[],
  target: 'BGN' | 'EUR',
): string {
  let bgn = new Decimal(0);
  let eur = new Decimal(0);
  for (const p of parts) {
    if (p.currency === 'BGN') bgn = bgn.plus(p.amount);
    else eur = eur.plus(p.amount);
  }
  if (target === 'BGN') {
    if (!eur.isZero()) throw new Error('a leva year cannot see euro deductions');
    return bgn.toFixed(2);
  }
  return (bgn.isZero() ? eur : convertBgnToEur(bgn).plus(eur)).toFixed(2);
}
