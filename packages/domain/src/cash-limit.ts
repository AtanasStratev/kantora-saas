import Decimal from 'decimal.js';
import { convertBgnToEur } from './rounding';

/**
 * The limit of the Закон за ограничаване на плащанията в брой (чл. 3, ал. 1) in the
 * currency of the books. The stored value is in leva, as in the text; from 2026 it is a
 * euro amount by ЗВЕРБ чл. 11, ал. 2 (conversion and rounding in rounding.ts).
 */
export function cashLimitIn(limitBgn: string, currency: 'BGN' | 'EUR'): string {
  return currency === 'BGN'
    ? new Decimal(limitBgn).toFixed(2)
    : convertBgnToEur(limitBgn).toFixed(2);
}

/** чл. 3, ал. 1: "равна на или надвишаваща" — the limit itself is already over. */
export function reachesCashLimit(amount: string, limit: string): boolean {
  return new Decimal(amount).abs().greaterThanOrEqualTo(limit);
}
