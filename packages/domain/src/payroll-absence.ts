/**
 * Leave and sick days (docs/phase7-plan.md step 5, ADR-0047). Pure functions; the numbers
 * (70 %, 2 days, 20 days, 30 days) come from `legal_parameter`, the calendar from ADR-0045.
 *
 * Texts (docs/legal/payroll/):
 * - Paid annual leave: КТ, чл. 155 (at least 20 working days), чл. 176а (lapses two years
 *   after the end of its year), чл. 177 (pay from the average daily gross of the last month
 *   with at least 10 worked days; otherwise from the agreed remuneration); НСОРЗ, чл. 18
 *   (the average and its coefficient), чл. 19, ал. 2 (not below the minimum wage).
 * - Sick days: КСО, чл. 40, ал. 5 (the employer pays the first working days at a percentage of
 *   the average daily gross of the month of onset, not below the agreed one); the rest is paid
 *   by НОИ (чл. 40, ал. 3).
 * - Unpaid leave: КТ, чл. 160; up to 30 working days a year count as service (ал. 3; КСО,
 *   чл. 9, ал. 2, т. 3).
 */
import Decimal from 'decimal.js';
import { formatAmount } from './input-format';

export type AbsenceKind = 'paid_leave' | 'sick' | 'unpaid_own' | 'unpaid_employer';

export const ABSENCE_LABEL: Record<AbsenceKind, string> = {
  paid_leave: 'Платен годишен отпуск',
  sick: 'Болничен',
  unpaid_own: 'Неплатен отпуск по желание на служителя',
  unpaid_employer: 'Неплатен отпуск по чл. 167а КТ или престой',
};

export type Absence = {
  id: string;
  kind: AbsenceKind;
  from: string;
  to: string;
  /** A sick sheet that continues the previous one: no new employer days. */
  continuesPrevious: boolean;
};

export type DayKind =
  'paid_leave' | 'sick_employer' | 'sick_noi' | 'unpaid_own' | 'unpaid_employer';

const iso = (d: Date) => d.toISOString().slice(0, 10);
const next = (day: string) => iso(new Date(Date.parse(`${day}T00:00:00Z`) + 86_400_000));

/** Every date from `from` to `to`, inclusive. */
export function datesBetween(from: string, to: string): string[] {
  const out: string[] = [];
  for (let x = from; x <= to; x = next(x)) out.push(x);
  return out;
}

/** Two absences of the same contract may not share a day. */
export function overlapping(list: readonly Pick<Absence, 'from' | 'to'>[]): boolean {
  const s = [...list].sort((a, b) => a.from.localeCompare(b.from));
  return s.some((a, i) => i > 0 && a.from <= (s[i - 1]?.to ?? ''));
}

/**
 * The kind of every working day covered by an absence. `isWorkingDay` comes from the
 * calendar of each year and throws for a year without one. The first `employerSickDays`
 * working days of a sick sheet that does not continue another one are the employer's.
 */
export function classifyDays(
  absences: readonly Absence[],
  isWorkingDay: (day: string) => boolean,
  employerSickDays: number,
): Map<string, DayKind> {
  const out = new Map<string, DayKind>();
  for (const a of absences) {
    let sickCount = 0;
    for (const day of datesBetween(a.from, a.to)) {
      if (!isWorkingDay(day)) continue;
      if (a.kind === 'sick') {
        sickCount += 1;
        out.set(
          day,
          !a.continuesPrevious && sickCount <= employerSickDays ? 'sick_employer' : 'sick_noi',
        );
      } else {
        out.set(day, a.kind);
      }
    }
  }
  return out;
}

/**
 * `daily` is not rounded: the texts only divide (НСОРЗ, чл. 18; КСО, чл. 40, ал. 5), so only
 * the amount for the days is rounded, in payroll-calc.ts (ADR-0047). Screens show it to the cent.
 */
export type AverageDaily = { daily: string; basis: string };

/**
 * Average daily gross for paid annual leave in a month.
 * - `baseMonth`: the last month before the leave with at least 10 worked days, with the
 *   remuneration earned for the worked days (НСОРЗ, чл. 17) and its working days; null when
 *   there is no such month (КТ, чл. 177, ал. 2).
 * - The average of the base month is corrected by the ratio of working days (НСОРЗ, чл. 18,
 *   ал. 2) and is not below the minimum wage per working day for a full day (чл. 19, ал. 2).
 */
export function averageDailyForLeave(a: {
  baseMonth: { label: string; earned: string; workedDays: number; workingDays: number } | null;
  agreedMonthly: string;
  yearWorkingDays: number;
  leaveMonthWorkingDays: number;
  minWageMonthly: string;
  fullTime: boolean;
}): AverageDaily {
  let daily: Decimal;
  let basis: string;
  if (a.baseMonth) {
    daily = new Decimal(a.baseMonth.earned)
      .dividedBy(a.baseMonth.workedDays)
      .times(a.baseMonth.workingDays)
      .dividedBy(a.leaveMonthWorkingDays);
    basis = `КТ, чл. 177, ал. 1; НСОРЗ, чл. 18, ал. 1 и 2: ${formatAmount(a.baseMonth.earned)} € за ${a.baseMonth.workedDays} отработени дни през ${a.baseMonth.label}, × ${a.baseMonth.workingDays}/${a.leaveMonthWorkingDays} работни дни`;
  } else {
    daily = new Decimal(a.agreedMonthly).times(12).dividedBy(a.yearWorkingDays);
    basis = `КТ, чл. 177, ал. 2; НСОРЗ, чл. 18, ал. 1: уговорените ${formatAmount(a.agreedMonthly)} € / средномесечно ${new Decimal(a.yearWorkingDays).dividedBy(12).toDecimalPlaces(2).toString().replace('.', ',')} работни дни (няма месец с поне 10 отработени дни)`;
  }
  if (a.fullTime) {
    const floor = new Decimal(a.minWageMonthly).dividedBy(a.leaveMonthWorkingDays);
    if (daily.lessThan(floor)) {
      daily = floor;
      basis += `; не по-малко от минималната заплата за ден (НСОРЗ, чл. 19, ал. 2): ${formatAmount(floor)} €`;
    }
  }
  return { daily: daily.toString(), basis };
}

/**
 * Average daily gross for the employer's sick days (КСО, чл. 40, ал. 5): the month of onset,
 * not below the agreed remuneration per working day of that month.
 */
export function averageDailyForSick(a: {
  monthLabel: string;
  earned: string;
  workedDays: number;
  agreedMonthly: string;
  workingDays: number;
}): AverageDaily {
  const agreed = new Decimal(a.agreedMonthly).dividedBy(a.workingDays);
  const actual = a.workedDays > 0 ? new Decimal(a.earned).dividedBy(a.workedDays) : new Decimal(0);
  const useAgreed = actual.lessThan(agreed);
  return {
    daily: (useAgreed ? agreed : actual).toString(),
    basis: useAgreed
      ? `КСО, чл. 40, ал. 5: среднодневното уговорено ${formatAmount(a.agreedMonthly)} € / ${a.workingDays} работни дни през ${a.monthLabel}`
      : `КСО, чл. 40, ал. 5: ${formatAmount(a.earned)} € за ${a.workedDays} отработени дни през ${a.monthLabel}`,
  };
}

export type LeaveYear = {
  year: number;
  entitled: number;
  used: number;
  remaining: number;
  /** КТ, чл. 176а, ал. 1: the right lapses after this date. */
  lapsesAfter: string;
  lapsed: boolean;
};

/**
 * Paid annual leave by year. Every year of the contract gets `annualDays` unless an
 * entitlement for that year was entered (for example in proportion to the months, НРВПО,
 * чл. 33). Days used are charged to the oldest year that has days left and has not lapsed
 * on the day of use. Days that cannot be charged are returned as `overdrawn`.
 */
export function leaveBalance(a: {
  startYear: number;
  endYear: number;
  annualDays: number;
  entitlements: readonly { year: number; days: number }[];
  /** Working days of paid leave, by date. */
  usedDays: readonly string[];
  asOf: string;
}): { years: LeaveYear[]; overdrawn: number } {
  const years: LeaveYear[] = [];
  for (let y = a.startYear; y <= a.endYear; y++) {
    const entitled = a.entitlements.find((e) => e.year === y)?.days ?? a.annualDays;
    years.push({
      year: y,
      entitled,
      used: 0,
      remaining: entitled,
      lapsesAfter: `${y + 2}-12-31`,
      lapsed: false,
    });
  }
  let overdrawn = 0;
  for (const day of [...a.usedDays].sort()) {
    const y = years.find(
      (x) => x.remaining > 0 && x.year <= Number(day.slice(0, 4)) && day <= x.lapsesAfter,
    );
    if (!y) {
      overdrawn += 1;
      continue;
    }
    y.used += 1;
    y.remaining -= 1;
  }
  for (const y of years) y.lapsed = a.asOf > y.lapsesAfter && y.remaining > 0;
  return { years, overdrawn };
}

/** Unpaid leave days in a year beyond those that count as service (КТ, чл. 160, ал. 3). */
export function unpaidBeyondService(unpaidDaysInYear: number, serviceDays: number): number {
  return Math.max(0, unpaidDaysInYear - serviceDays);
}
