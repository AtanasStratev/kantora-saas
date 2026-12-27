/**
 * Quantities by account (ADR-0066). An account keeps a quantity in one unit; a line's
 * quantity goes the way of its side: in on the debit, out on the credit. Quantities are
 * exact decimals with up to 4 places and are never rounded.
 */
import Decimal from 'decimal.js';
import { formatAmount, parseAmount, type ParseResult } from './input-format';
import type { Side } from './journal';

const D = Decimal.clone({ precision: 40 });
export const QUANTITY_DECIMALS = 4;
const MAX = new D(10).pow(15);

/** A typed quantity ("1 250,5"); empty → none. Zero and negative ones are refused. */
export function parseQuantity(text: string): ParseResult<string | null> {
  if (!text.trim()) return { ok: true, value: null };
  const r = parseAmount(text, QUANTITY_DECIMALS);
  if (!r.ok) {
    return { ok: false, error: 'Количеството е число с до 4 знака след запетаята.' };
  }
  const v = new D(r.value);
  if (v.lte(0)) return { ok: false, error: 'Количеството трябва да е положително.' };
  if (v.gte(MAX)) return { ok: false, error: 'Количеството е твърде голямо.' };
  return { ok: true, value: v.toFixed() };
}

/** "1 250,5": grouped, without trailing zeros. */
export function formatQuantity(value: string | Decimal): string {
  const d = new D(value);
  return formatAmount(d, d.decimalPlaces());
}

/** The quantity to write on a line of `side` so that it moves the balance by `signed`. */
export function lineQuantity(signed: string, side: Side): string | null {
  const q = new D(signed);
  if (q.isZero()) return null;
  return (side === 'D' ? q : q.negated()).toFixed();
}
