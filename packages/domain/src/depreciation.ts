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

/** The asset's values after the plan's last month (at a disposal: after its month). */
export type PlanEnd = {
  currency: Money;
  cost: string;
  residualValue: string;
  accumulated: string;
  bookValue: string;
};

export type AccountingPlan = {
  months: PlanMonth[];
  conversion: PlanEuroConversion | null;
  end: PlanEnd;
};

const zero = new Decimal(0);
const s2 = (d: Decimal) => d.toFixed(2);

/**
 * A change of the asset after it is put in use (Phase 5 step 6, ADR-0034). Amounts are in
 * the books' currency of the change date (BGN up to 2025, EUR from 2026).
 *   improvement: a subsequent cost that adds to the cost (СС 4, т. 6.5 в; СС 16; ЗКПО
 *     чл. 63), optionally with a new useful life;
 *   revision: a new useful life and/or residual value (СС 4, т. 6.5 б, г; т. 7.2);
 *   suspend / resume: out of use and back (СС 4, т. 6.1–6.2; ЗКПО чл. 59);
 *   taxRate: the tax norm from the year of the date on (ЗКПО чл. 55: once for a year).
 */
export type AssetChange =
  | { kind: 'improvement'; date: string; amount: string; usefulLifeMonths?: number | null }
  | {
      kind: 'revision';
      date: string;
      usefulLifeMonths?: number | null;
      residualValue?: string | null;
    }
  | { kind: 'suspend'; date: string }
  | { kind: 'resume'; date: string }
  | { kind: 'taxRate'; date: string; ratePercent: string };

/**
 * The values of an asset taken over from another program (Phase 5 step 8, ADR-0036): the
 * accumulated depreciation at the end of the month of `date`, in the books' currency of
 * that date. The plans go on from the next month; the months before are not listed.
 */
export type PlanOpening = {
  date: string;
  accumulated: string;
  /** Null: not a tax depreciable asset. */
  taxAccumulated: string | null;
};

const currencyOf = (date: string): Money => (idx(date) < EURO_START ? 'BGN' : 'EUR');
/** An amount of `date`'s currency in `cur` (a lev amount converted, rounding.ts). */
const inCurrency = (amount: string, date: string, cur: Money): Decimal =>
  currencyOf(date) === cur ? new Decimal(amount) : convertBgnToEur(amount);
const byDate = (a: AssetChange, b: AssetChange) => (a.date < b.date ? -1 : a.date > b.date ? 1 : 0);

/**
 * Accounting plan with the asset's changes. Every change takes effect from the month after
 * its date (СС 4, т. 6.1–6.2; prospective by т. 7.2). At a change the rest of the
 * depreciable amount is spread straight over the months left of the useful life; months
 * out of use are not depreciated and do not count. A lev asset is converted on 01.01.2026.
 */
export function accountingPlan(input: {
  cost: string;
  residualValue: string;
  usefulLifeMonths: number;
  putInUseDate: string | null;
  currency: Money;
  changes?: AssetChange[];
  /** Written off on this date: the plan ends with its month (СС 4, т. 6.2). */
  disposalDate?: string | null;
  /** Taken over with its accumulated depreciation at this date. */
  opening?: PlanOpening | null;
}): AccountingPlan {
  const disposal = input.disposalDate ?? null;
  const opening = input.putInUseDate === null ? null : (input.opening ?? null);
  const cut = disposal === null ? Infinity : idx(disposal);
  const useStart = input.putInUseDate === null ? Infinity : idx(input.putInUseDate) + 1; // т. 6.1
  const start = opening ? Math.max(useStart, idx(opening.date) + 1) : useStart;
  const changes = (input.changes ?? [])
    .filter((c) => c.kind !== 'taxRate' && (disposal === null || c.date <= disposal))
    .sort(byDate);
  let cur: Money = input.currency;
  let cost = new Decimal(input.cost);
  let residual = new Decimal(input.residualValue);
  let life = input.usefulLifeMonths;
  let acc = zero;
  let done = 0;
  let suspended = false;
  let monthly: Decimal | null = null;
  let conversion: PlanEuroConversion | null = null;
  let next = 0;
  const months: PlanMonth[] = [];
  const convert = () => {
    conversion = {
      cost: s2(convertBgnToEur(cost)),
      residualValue: s2(convertBgnToEur(residual)),
      accumulated: s2(convertBgnToEur(acc)),
    };
    cost = new Decimal(conversion.cost);
    residual = new Decimal(conversion.residualValue);
    acc = new Decimal(conversion.accumulated);
    cur = 'EUR';
    monthly = null;
  };
  if (opening) {
    // The months of the useful life already used, and what was charged in them.
    done = Math.max(0, idx(opening.date) + 1 - useStart);
    acc = new Decimal(opening.accumulated);
    if (cur === 'BGN' && currencyOf(opening.date) === 'EUR') {
      conversion = {
        cost: s2(convertBgnToEur(cost)),
        residualValue: s2(convertBgnToEur(residual)),
        accumulated: s2(acc),
      };
      cost = new Decimal(conversion.cost);
      residual = new Decimal(conversion.residualValue);
      cur = 'EUR';
    }
  }
  const lastChange = changes.at(-1);
  const lastEffect = lastChange ? idx(lastChange.date) + 1 : start;
  for (let i = start; i < start + 2400 && i <= cut; i++) {
    if (cur === 'BGN' && i >= EURO_START) convert();
    for (let c = changes[next]; c && idx(c.date) + 1 <= i; c = changes[++next]) {
      if (c.kind === 'improvement') {
        cost = cost.plus(inCurrency(c.amount, c.date, cur));
        if (c.usefulLifeMonths) life = c.usefulLifeMonths;
      } else if (c.kind === 'revision') {
        if (c.usefulLifeMonths) life = c.usefulLifeMonths;
        if (c.residualValue != null) residual = inCurrency(c.residualValue, c.date, cur);
      } else if (c.kind === 'suspend') {
        suspended = true;
      } else if (c.kind === 'resume') {
        suspended = false;
      }
      monthly = null;
    }
    const left = cost.minus(residual).minus(acc);
    const finished = left.lte(0) || done >= life;
    if ((finished || suspended) && i >= lastEffect) break;
    if (suspended || left.lte(0)) continue;
    // Life used up while value is left (an improvement without a new life): all at once.
    const remaining = Math.max(life - done, 1);
    monthly ??= roundHalfUp(left.dividedBy(remaining), 2);
    const amount = remaining === 1 ? left : Decimal.min(monthly, left);
    acc = acc.plus(amount);
    done += 1;
    months.push({
      ...ym(i),
      currency: cur,
      amount: s2(amount),
      accumulated: s2(acc),
      bookValue: s2(cost.minus(acc)),
    });
  }
  // A cost completed in the month of the disposal is written off with the asset.
  for (let c = changes[next]; c; c = changes[++next]) {
    if (c.kind === 'improvement') cost = cost.plus(inCurrency(c.amount, c.date, cur));
  }
  // Fully depreciated in leva: the values still exist on 01.01.2026 and are converted
  // (unless the asset was written off before).
  const inUse = input.putInUseDate !== null || disposal !== null;
  if (input.currency === 'BGN' && cur === 'BGN' && cut >= EURO_START && inUse) convert();
  const end: PlanEnd = {
    currency: cur,
    cost: s2(cost),
    residualValue: s2(residual),
    accumulated: s2(acc),
    bookValue: s2(cost.minus(acc)),
  };
  return { months, conversion, end };
}

/** Fully depreciated for accounting purposes at the plan's end (ЗКПО чл. 60, ал. 3, т. 1). */
export const fullyDepreciated = (end: PlanEnd) =>
  new Decimal(end.accumulated).gte(new Decimal(end.cost).minus(end.residualValue));

export type TaxYear = {
  year: number;
  /** Months of the year with tax depreciation. */
  months: number;
  ratePercent: string;
  currency: Money;
  /** ГДА of the year, after the reversal of чл. 59, ал. 2 if any. */
  amount: string;
  /** The reversal of чл. 59, ал. 2 included in `amount` (negative), or null. */
  reversal: string | null;
  das: string;
  accumulated: string;
  taxValue: string;
};

/** When the asset leaves the tax plan, and its tax value then (ЗКПО чл. 60, чл. 66, ал. 2). */
export type TaxWriteOff = {
  year: number;
  /** The month it leaves at its start (чл. 60, ал. 2), or null: fully depreciated (ал. 1). */
  month: number | null;
  currency: Money;
  taxValue: string;
};

export type TaxPlan = {
  years: TaxYear[];
  conversion: { das: string; accumulated: string } | null;
  writeOff: TaxWriteOff | null;
};

/**
 * Tax plan by years (ЗКПО чл. 58, ал. 3): ГДА = ДАС × ГДАН × M/12, a month at a time and
 * rounded once a year, capped by what is left of the ДАС (чл. 53, ал. 3).
 *   Improvements add to the ДАС from the start of the month they are completed (чл. 63).
 *   Out of use for MORE than 12 months (чл. 59): depreciation stops from the month after
 *   the 12th and resumes from the month of the return; the 12 months already charged are
 *   taken back in the year the 12th falls in (ал. 2). Out of use for 12 months or less:
 *   no change.
 *   The norm is the asset's, or the one set for the year (чл. 55, once a year).
 * A lev asset is converted on 01.01.2026: the ДАС and the accumulated amount.
 */
export function taxPlan(input: {
  cost: string;
  currency: Money;
  putInUseDate: string | null;
  taxStart: 'same_month' | 'next_month';
  ratePercent: string;
  changes?: AssetChange[];
  /**
   * Written off for accounting on `date`. The asset leaves the tax plan at the start of
   * that month (чл. 60, ал. 2), unless it was fully depreciated for accounting: then it
   * stays until fully depreciated for tax (ал. 3, т. 1 and ал. 4).
   */
  disposal?: { date: string; fullyDepreciated: boolean } | null;
  /** Taken over with its accumulated tax depreciation at this date. */
  opening?: PlanOpening | null;
}): TaxPlan {
  const disposal = input.disposal ?? null;
  const cut = disposal && !disposal.fullyDepreciated ? idx(disposal.date) : Infinity;
  if (input.putInUseDate === null) {
    if (!disposal) return { years: [], conversion: null, writeOff: null };
    const era = currencyOf(disposal.date);
    const das = input.currency === era ? new Decimal(input.cost) : convertBgnToEur(input.cost);
    const at = ym(idx(disposal.date));
    return {
      years: [],
      conversion: null,
      writeOff: { year: at.year, month: at.month, currency: era, taxValue: s2(das) },
    };
  }
  const opening = input.opening ?? null;
  const useStart = idx(input.putInUseDate) + (input.taxStart === 'next_month' ? 1 : 0);
  const start = opening ? Math.max(useStart, idx(opening.date) + 1) : useStart;
  const changes = [...(input.changes ?? [])]
    .filter((c) => !disposal || c.kind === 'taxRate' || c.date <= disposal.date)
    .sort(byDate);
  const rateOf = (year: number) => {
    let r = input.ratePercent;
    for (const c of changes) {
      if (c.kind === 'taxRate' && Number(c.date.slice(0, 4)) <= year) r = c.ratePercent;
    }
    return new Decimal(r);
  };
  // Months out of use (from the month after the suspension to the month before the return).
  const off: [number, number][] = [];
  const reversals = new Map<number, number[]>(); // year → the 12 months taken back
  let from: number | null = null;
  const close = (to: number) => {
    if (from === null) return;
    if (to - from > 12) {
      const first = from;
      const twelve = Array.from({ length: 12 }, (_, k) => first + k);
      const year = Math.floor((first + 11) / 12);
      reversals.set(year, [...(reversals.get(year) ?? []), ...twelve]);
      off.push([first + 12, to]);
    }
    from = null;
  };
  for (const c of changes) {
    if (c.kind === 'suspend' && from === null) from = idx(c.date) + 1;
    if (c.kind === 'resume') close(idx(c.date));
  }
  close(cut);
  const isOff = (m: number) => off.some(([a, b]) => m >= a && m < b);

  let cur: Money = input.currency;
  let das = new Decimal(input.cost);
  let acc = new Decimal(opening?.taxAccumulated ?? 0);
  let conversion: TaxPlan['conversion'] = null;
  if (opening && cur === 'BGN' && currencyOf(opening.date) === 'EUR') {
    conversion = { das: s2(convertBgnToEur(das)), accumulated: s2(acc) };
    das = new Decimal(conversion.das);
    cur = 'EUR';
  }
  const charged = new Map<number, { amount: Decimal; currency: Money }>();
  const years: TaxYear[] = [];
  let next = 0;
  for (let year = Math.floor(start / 12); year < Math.floor(start / 12) + 200; year++) {
    if (year * 12 > cut) break;
    if (cur === 'BGN' && year >= 2026) {
      conversion = { das: s2(convertBgnToEur(das)), accumulated: s2(convertBgnToEur(acc)) };
      das = new Decimal(conversion.das);
      acc = new Decimal(conversion.accumulated);
      cur = 'EUR';
    }
    const rate = rateOf(year);
    let sum = zero;
    let n = 0;
    for (let m = Math.max(year * 12, start); m < year * 12 + 12; m++) {
      for (let c = changes[next]; c && idx(c.date) <= m; c = changes[++next]) {
        if (c.kind === 'improvement') das = das.plus(inCurrency(c.amount, c.date, cur));
      }
      if (isOff(m) || m >= cut) continue;
      // Fully depreciated during the year: the months after it do not count.
      if (roundHalfUp(sum, 2).gte(das.minus(acc))) continue;
      const amt = das.times(rate).dividedBy(1200);
      sum = sum.plus(amt);
      charged.set(m, { amount: amt, currency: cur });
      n += 1;
    }
    let back = zero;
    for (const m of reversals.get(year) ?? []) {
      const c = charged.get(m);
      if (!c) continue;
      back = back.plus(c.currency === cur ? c.amount : convertBgnToEur(roundHalfUp(c.amount, 2)));
    }
    const gross = Decimal.min(roundHalfUp(sum, 2), das.minus(acc));
    const reversal = roundHalfUp(back, 2);
    const amount = gross.minus(reversal);
    const pending = next < changes.length || [...reversals.keys()].some((y) => y > year);
    if ((n === 0 || gross.isZero()) && reversal.isZero()) {
      const forever = off.some(([a, b]) => a <= year * 12 && b === Infinity);
      if (!pending && (acc.gte(das) || forever)) break;
      continue;
    }
    acc = acc.plus(amount);
    years.push({
      year,
      months: n,
      ratePercent: rate.toString(),
      currency: cur,
      amount: s2(amount),
      reversal: reversal.isZero() ? null : s2(reversal.negated()),
      das: s2(das),
      accumulated: s2(acc),
      taxValue: s2(das.minus(acc)),
    });
    if (acc.gte(das) && !pending) break;
  }
  if (input.currency === 'BGN' && cur === 'BGN' && cut >= EURO_START) {
    conversion = { das: s2(convertBgnToEur(das)), accumulated: s2(convertBgnToEur(acc)) };
  }
  let writeOff: TaxWriteOff | null = null;
  if (cut !== Infinity) {
    // A completed cost of the month of the disposal still enters the ДАС (чл. 63).
    for (let c = changes[next]; c; c = changes[++next]) {
      if (c.kind === 'improvement') das = das.plus(inCurrency(c.amount, c.date, cur));
    }
    const at = ym(cut);
    const era: Money = cut >= EURO_START ? 'EUR' : 'BGN';
    const value = cur === era ? das.minus(acc) : convertBgnToEur(das).minus(convertBgnToEur(acc));
    writeOff = { year: at.year, month: at.month, currency: era, taxValue: s2(value) };
  } else if (disposal) {
    const last = years.at(-1);
    writeOff = {
      year: last?.year ?? ym(idx(disposal.date)).year,
      month: null,
      currency: last?.currency ?? currencyOf(disposal.date),
      taxValue: '0.00',
    };
  }
  return { years, conversion, writeOff };
}

export type DisposalKind = 'sale' | 'scrap' | 'shortage';

/**
 * ЗКПО чл. 66 for the ГДД: the accounting result is increased by the book value in the
 * year of the accounting write-off (ал. 1) and decreased by the tax value in the year the
 * asset leaves the tax plan (ал. 2). Neither for a shortage whose tax value exceeds the
 * book value (ал. 3, т. 1: when the expense of the shortage is not recognised).
 */
export function disposalTaxEffect(input: {
  kind: DisposalKind;
  bookValue: string;
  taxValue: string;
}): { increase: string; decrease: string; shortageException: boolean } {
  const shortageException =
    input.kind === 'shortage' && new Decimal(input.taxValue).gt(input.bookValue);
  return {
    increase: shortageException ? '0.00' : input.bookValue,
    decrease: shortageException ? '0.00' : input.taxValue,
    shortageException,
  };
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

/**
 * What the books hold as accumulated depreciation of an asset at a date in `currency`
 * (Phase 5 step 9, ADR-0037): the opening value taken over (ADR-0036) and the accruals
 * posted up to then. Lev amounts are converted as totals (rounding.ts), as the accrual
 * does (ADR-0033).
 */
export function postedAccumulated(input: {
  currency: Money;
  opening: { accumulated: string; currency: Money } | null;
  postedBgn: string;
  postedEur: string;
}): string {
  let bgn = new Decimal(input.postedBgn);
  let eur = new Decimal(input.postedEur);
  if (input.opening) {
    if (input.opening.currency === 'BGN') bgn = bgn.plus(input.opening.accumulated);
    else eur = eur.plus(input.opening.accumulated);
  }
  return s2(input.currency === 'BGN' ? bgn : convertBgnToEur(bgn).plus(eur));
}

/** The accounting depreciation of a plan in a year (the plan's months of that year). */
export function planInYear(plan: AccountingPlan, year: number): string {
  return s2(plan.months.filter((m) => m.year === year).reduce((s, m) => s.plus(m.amount), zero));
}
