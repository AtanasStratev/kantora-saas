/**
 * The two depreciation plans of an asset (Phase 5 step 4, ADR-0032). Pure functions.
 *
 * Accounting (СС 4): straight line over the useful life, from the month AFTER the asset is
 * put in use (т. 6.1), on cost less residual value (т. 2, 4.2). The monthly amount is
 * rounded once (rounding.ts); the last month takes what is left, so the plan adds up to
 * the depreciable amount exactly and never goes below the residual value.
 *
 * Tax (ЗКПО чл. 58): per year, ГДА = ДАС × ГДАН × M/12, from the month the asset is put in
 * use or the next one (the company's policy); the accumulated tax depreciation never
 * exceeds the ДАС (чл. 53, ал. 3). ДАС is the cost (чл. 53, ал. 1, without provisions and
 * grants, which the register does not carry).
 *
 * Euro: an asset in leva is planned in leva up to December 2025. On 01.01.2026 its values
 * are converted one by one (ЗВЕРБ чл. 48, ал. 2; evroto.bg guidance т. 4.5): the cost, the
 * residual value and the accumulated depreciation, each by чл. 12–13 (rounding.ts). The
 * rest of the plan is in euro over the remaining months (accounting) or on the converted
 * ДАС (tax). Open question for the pilot accountant (docs/legal/README.md).
 */
import Decimal from 'decimal.js';
import { convertBgnToEur, roundHalfUp } from './rounding';

export type Money = 'BGN' | 'EUR';

/** Months are counted as year*12 + (month-1). */
const EURO_START = 2026 * 12;
const idx = (date: string) => Number(date.slice(0, 4)) * 12 + Number(date.slice(5, 7)) - 1;
const ym = (i: number) => ({ year: Math.floor(i / 12), month: (i % 12) + 1 });

export type PlanMonth = {
  year: number;
  month: number;
  currency: Money;
  amount: string;
  accumulated: string;
  bookValue: string;
};

export type PlanEuroConversion = {
  cost: string;
  residualValue: string;
  accumulated: string;
};

export type AccountingPlan = { months: PlanMonth[]; conversion: PlanEuroConversion | null };

const zero = new Decimal(0);
const s2 = (d: Decimal) => d.toFixed(2);

/** Straight line over `months` from month index `from`, on `depreciable`. */
function straightLine(
  from: number,
  months: number,
  depreciable: Decimal,
  currency: Money,
  cost: Decimal,
  accumulatedBefore: Decimal,
  until?: number,
): { lines: PlanMonth[]; accumulated: Decimal } {
  const lines: PlanMonth[] = [];
  let acc = accumulatedBefore;
  let left = depreciable;
  const monthly = months > 0 ? roundHalfUp(depreciable.dividedBy(months), 2) : zero;
  for (let k = 1; k <= months && left.gt(0); k++) {
    const i = from + k - 1;
    if (until !== undefined && i >= until) break;
    const amount = k === months ? left : Decimal.min(monthly, left);
    acc = acc.plus(amount);
    left = left.minus(amount);
    lines.push({
      ...ym(i),
      currency,
      amount: s2(amount),
      accumulated: s2(acc),
      bookValue: s2(cost.minus(acc)),
    });
  }
  return { lines, accumulated: acc };
}

export function accountingPlan(input: {
  cost: string;
  residualValue: string;
  usefulLifeMonths: number;
  putInUseDate: string | null;
  currency: Money;
}): AccountingPlan {
  if (input.putInUseDate === null) return { months: [], conversion: null };
  const start = idx(input.putInUseDate) + 1; // СС 4, т. 6.1
  const cost = new Decimal(input.cost);
  const residual = new Decimal(input.residualValue);
  const life = input.usefulLifeMonths;
  if (input.currency === 'EUR') {
    const r = straightLine(start, life, cost.minus(residual), 'EUR', cost, zero);
    return { months: r.lines, conversion: null };
  }
  // Leva up to December 2025, then the converted values in euro.
  const lev = straightLine(start, life, cost.minus(residual), 'BGN', cost, zero, EURO_START);
  const done = lev.lines.length;
  const conversion: PlanEuroConversion = {
    cost: s2(convertBgnToEur(input.cost)),
    residualValue: s2(convertBgnToEur(input.residualValue)),
    accumulated: s2(convertBgnToEur(lev.accumulated)),
  };
  // Fully depreciated in leva: the values still exist on 01.01.2026 and are converted.
  if (lev.accumulated.gte(cost.minus(residual))) return { months: lev.lines, conversion };
  const costEur = new Decimal(conversion.cost);
  const accEur = new Decimal(conversion.accumulated);
  const leftEur = costEur.minus(conversion.residualValue).minus(accEur);
  const from = Math.max(start, EURO_START);
  const eur = straightLine(from, life - done, Decimal.max(leftEur, zero), 'EUR', costEur, accEur);
  return { months: [...lev.lines, ...eur.lines], conversion };
}

export type TaxYear = {
  year: number;
  months: number;
  ratePercent: string;
  currency: Money;
  amount: string;
  accumulated: string;
  taxValue: string;
};

export type TaxPlan = { years: TaxYear[]; conversion: { das: string; accumulated: string } | null };

/** The year's ГДА by чл. 58, ал. 3, capped by what is left of the ДАС. */
function taxYears(
  firstMonth: number,
  das: Decimal,
  accBefore: Decimal,
  rate: Decimal,
  currency: Money,
  untilYear?: number,
): { years: TaxYear[]; accumulated: Decimal } {
  const years: TaxYear[] = [];
  let acc = accBefore;
  let year = Math.floor(firstMonth / 12);
  let months = 12 - (firstMonth % 12);
  for (let guard = 0; guard < 200 && acc.lt(das); guard++) {
    if (untilYear !== undefined && year >= untilYear) break;
    const m = months;
    const gda = roundHalfUp(das.times(rate).dividedBy(100).times(m).dividedBy(12), 2);
    const amount = Decimal.min(gda, das.minus(acc));
    acc = acc.plus(amount);
    years.push({
      year,
      months: m,
      ratePercent: rate.toString(),
      currency,
      amount: s2(amount),
      accumulated: s2(acc),
      taxValue: s2(das.minus(acc)),
    });
    year += 1;
    months = 12;
  }
  return { years, accumulated: acc };
}

export function taxPlan(input: {
  cost: string;
  currency: Money;
  putInUseDate: string | null;
  taxStart: 'same_month' | 'next_month';
  ratePercent: string;
}): TaxPlan {
  if (input.putInUseDate === null) return { years: [], conversion: null };
  const start = idx(input.putInUseDate) + (input.taxStart === 'next_month' ? 1 : 0);
  const rate = new Decimal(input.ratePercent);
  const das = new Decimal(input.cost);
  if (input.currency === 'EUR') {
    return { years: taxYears(start, das, zero, rate, 'EUR').years, conversion: null };
  }
  const lev = taxYears(start, das, zero, rate, 'BGN', 2026);
  const conversion = {
    das: s2(convertBgnToEur(input.cost)),
    accumulated: s2(convertBgnToEur(lev.accumulated)),
  };
  if (lev.accumulated.gte(das)) return { years: lev.years, conversion };
  const from = Math.max(start, EURO_START);
  const eur = taxYears(
    from,
    new Decimal(conversion.das),
    new Decimal(conversion.accumulated),
    rate,
    'EUR',
  );
  return { years: [...lev.years, ...eur.years], conversion };
}

export type YearMonth = { year: number; month: number };

/** What one monthly accrual charges an asset (Phase 5 step 5, ADR-0033). */
export type Accrual = {
  amount: string;
  /** How many plan months it covers: more than 1 means it catches up missed months. */
  months: number;
};

/**
 * The accrual of `period` for one asset: what the plan has accumulated from the first month
 * of the company's books up to the period, less what is already posted (not reversed).
 * A missed month is caught up by the next accrual. In euro, the plan's lev months and the
 * posted lev amounts are each converted as a total (rounding.ts), as the plan converts the
 * accumulated depreciation on 01.01.2026. Null when there is nothing to charge.
 */
export function monthlyAccrual(input: {
  plan: AccountingPlan;
  period: YearMonth;
  /** The currency of the books in the period's year. */
  currency: Money;
  postedBgn: string;
  postedEur: string;
  lastPosted: YearMonth | null;
  booksFrom: YearMonth;
}): Accrual | null {
  const at = (p: YearMonth) => p.year * 12 + p.month - 1;
  const target = at(input.period);
  const from = at(input.booksFrom);
  const inRange = input.plan.months.filter((m) => at(m) >= from && at(m) <= target);
  const sum = (c: Money) =>
    inRange.filter((m) => m.currency === c).reduce((s, m) => s.plus(m.amount), zero);
  const planned =
    input.currency === 'BGN' ? sum('BGN') : convertBgnToEur(sum('BGN')).plus(sum('EUR'));
  const posted =
    input.currency === 'BGN'
      ? new Decimal(input.postedBgn)
      : convertBgnToEur(input.postedBgn).plus(input.postedEur);
  const amount = planned.minus(posted);
  if (amount.lte(0)) return null;
  const after = input.lastPosted ? at(input.lastPosted) : from - 1;
  const months = inRange.filter((m) => at(m) > after).length;
  return { amount: s2(amount), months: Math.max(months, 1) };
}
