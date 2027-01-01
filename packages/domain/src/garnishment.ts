/**
 * How much of a month's pay can be garnished (ADR-0082). Pure.
 *
 * ГПК, чл. 446 (docs/legal/payroll/GPK-lex-bg-2027-01-02.txt): by bands of the minimum wage, on
 * the pay after tax and contributions (ал. 2); the fraction is of the whole income and at least
 * the minimum wage is left (ал. 3). Maintenance is taken in full first and the rest is counted on
 * what remains (ал. 4).
 */
import Decimal from 'decimal.js';
import { roundHalfUp, toMoneyString } from './rounding';

export type GarnishmentLimit = { limit: string; basis: string };

const ART = 'ГПК, чл. 446, ал. 1';

/** `income`: the pay after tax, contributions and maintenance. */
export function garnishmentLimit(
  income: string | Decimal,
  minWage: string,
  children: boolean,
): GarnishmentLimit {
  const x = new Decimal(income);
  const w = new Decimal(minWage);
  // „над минималната работна заплата“: up to it nothing is taken.
  if (x.lte(w)) return { limit: '0.00', basis: ART };
  // „между …“ does not say where exactly two (four) wages belong: the smaller deduction is taken.
  if (x.lte(w.times(4))) {
    const first = x.lte(w.times(2));
    const part = roundHalfUp(x.dividedBy(first ? (children ? 4 : 3) : children ? 3 : 2));
    return {
      limit: toMoneyString(Decimal.min(part, x.minus(w))),
      basis: `${ART}, т. ${first ? 1 : 2} и ал. 3`,
    };
  }
  return {
    limit: toMoneyString(x.minus(roundHalfUp(w.times(children ? '2.5' : '2')))),
    basis: `${ART}, т. 3`,
  };
}
