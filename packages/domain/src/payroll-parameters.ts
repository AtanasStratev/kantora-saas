/**
 * Payroll parameters and the working-day calendar (docs/phase7-plan.md step 3, ADR-0045).
 * Pure functions: the values themselves are in `legal_parameter` with their sources
 * (docs/legal/README.md, „ТРЗ“); nothing here is a rate or an amount.
 */
import { z } from 'zod';
import { isIsoDate } from './employees';
import type { IsoDate } from './input-format';

const Pct = z.string().regex(/^\d{1,3}(\.\d{1,4})?$/);
const Money = z.string().regex(/^\d{1,7}\.\d{2}$/);

/** Employer / employee split of one contribution, in per cent of the insurable income. */
export const Split = z.object({ employer: Pct, employee: Pct });
export type Split = z.infer<typeof Split>;

/** КСО, чл. 6, ал. 1 и 3; чл. 157 (UPF): the contribution rates for employees. */
export const SocialRates = z.object({
  pensionBornBefore1960: Split,
  pensionBornAfter1959: Split,
  illnessMaternity: Split,
  unemployment: Split,
  universalPensionFund: Split,
});
export type SocialRates = z.infer<typeof SocialRates>;

/** ЗБДОО, приложения № 1 и 1А: minimum insurable income by activity row and group (1–9). */
export const MinIncomeTable = z.object({
  currency: z.literal('EUR'),
  groups: z.array(z.string()).length(9),
  rows: z
    .array(
      z.object({
        n: z.number().int().positive(),
        label: z.string().min(1),
        amounts: z.array(Money.nullable()).length(9),
      }),
    )
    .min(1),
});
export type MinIncomeTable = z.infer<typeof MinIncomeTable>;

/** ЗБДОО, приложения № 2 и 2А: the work-accident fund rate by КИД-2025 division. */
export const AccidentRateTable = z.object({
  classification: z.literal('КИД-2025'),
  rows: z
    .array(z.object({ kid: z.string().regex(/^\d{2}$/), name: z.string().min(1), rate: Pct }))
    .min(1),
});
export type AccidentRateTable = z.infer<typeof AccidentRateTable>;

/** Days that are not working days in a year, besides Saturdays and Sundays. */
export const NonWorkingDays = z.object({
  days: z
    .array(
      z.object({
        date: z.string().refine(isIsoDate),
        name: z.string().min(1),
        basis: z.string().min(1),
      }),
    )
    .min(1),
});
export type NonWorkingDays = z.infer<typeof NonWorkingDays>;

export function minInsurableIncome(
  table: MinIncomeTable,
  row: number,
  group: number,
): string | null {
  const r = table.rows.find((x) => x.n === row);
  if (!r || !Number.isInteger(group) || group < 1 || group > 9) return null;
  return r.amounts[group - 1] ?? null;
}

export function workAccidentRate(table: AccidentRateTable, kid: string): string | null {
  return table.rows.find((r) => r.kid === kid)?.rate ?? null;
}

// ----------------------------------------------------------------------------------------
// Calendar
// ----------------------------------------------------------------------------------------

const iso = (d: Date) => d.toISOString().slice(0, 10);
const utc = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d));
const addDays = (d: Date, n: number) => new Date(d.getTime() + n * 86_400_000);
const isWeekend = (d: Date) => d.getUTCDay() === 0 || d.getUTCDay() === 6;

/**
 * Orthodox Easter Sunday (Gregorian date) by the Julian computus. The Labour Code (чл. 154,
 * ал. 1) refers to the days "определени за празнуването му"; the result is checked against
 * the seeded calendar of each year (tests), never used without it.
 */
export function orthodoxEaster(year: number): IsoDate {
  const a = year % 4;
  const b = year % 7;
  const c = year % 19;
  const d = (19 * c + 15) % 30;
  const e = (2 * a + 4 * b - d + 34) % 7;
  const month = Math.floor((d + e + 114) / 31);
  const day = ((d + e + 114) % 31) + 1;
  // Julian → Gregorian: 13 days for 1900–2099.
  return iso(addDays(utc(year, month, day), 13));
}

export type CalendarDay = { date: IsoDate; name: string; basis: string };

/**
 * Non-working days by КТ, чл. 154 (docs/legal/payroll/KT-lex-bg-2026-12-18.txt):
 * - ал. 1: the official holidays. 1 November is "неприсъствен за всички учебни заведения"
 *   only, so it is not a non-working day for employees (ADR-0045, question to the pilot).
 * - ал. 2: when an official holiday other than Easter falls on a Saturday and/or Sunday,
 *   the first (or first two) working days after it are non-working.
 * One-off days by the Council of Ministers (ал. 3) are data, added separately.
 */
export function laborCodeNonWorkingDays(year: number): CalendarDay[] {
  const fixed: [number, number, string][] = [
    [1, 1, 'Нова година'],
    [3, 3, 'Ден на Освобождението'],
    [5, 1, 'Ден на труда'],
    [5, 6, 'Гергьовден'],
    [5, 24, 'Ден на светите братя Кирил и Методий'],
    [9, 6, 'Ден на Съединението'],
    [9, 22, 'Ден на Независимостта'],
    [12, 24, 'Бъдни вечер'],
    [12, 25, 'Рождество Христово'],
    [12, 26, 'Рождество Христово'],
  ];
  const out = new Map<string, CalendarDay>();
  const add = (d: Date, name: string, basis: string) => {
    const k = iso(d);
    if (!out.has(k)) out.set(k, { date: k, name, basis });
  };
  const easter = new Date(`${orthodoxEaster(year)}T00:00:00Z`);
  add(addDays(easter, -2), 'Велики петък', 'КТ, чл. 154, ал. 1');
  add(addDays(easter, -1), 'Велика събота', 'КТ, чл. 154, ал. 1');
  add(easter, 'Великден', 'КТ, чл. 154, ал. 1');
  add(addDays(easter, 1), 'Великден', 'КТ, чл. 154, ал. 1');

  const holidays = fixed.map(([m, d, name]) => ({ date: utc(year, m, d), name }));
  for (const h of holidays) add(h.date, h.name, 'КТ, чл. 154, ал. 1');
  // ал. 2: a weekend holiday moves to the first working day(s) after the run of
  // weekend days and holidays that contains it.
  const taken = new Set(out.keys());
  for (const h of holidays) {
    if (!isWeekend(h.date)) continue;
    let d = addDays(h.date, 1);
    while (isWeekend(d) || taken.has(iso(d))) d = addDays(d, 1);
    taken.add(iso(d));
    add(d, `${h.name} (неприсъствен по ал. 2)`, 'КТ, чл. 154, ал. 2');
  }
  return [...out.values()].sort((a, b) => a.date.localeCompare(b.date));
}

/** Working days of a month: Monday to Friday (КТ, чл. 136, ал. 1) minus non-working days. */
export function workingDays(year: number, month: number, nonWorking: readonly CalendarDay[]) {
  const off = new Set(nonWorking.map((d) => d.date));
  const days: IsoDate[] = [];
  for (let d = utc(year, month, 1); d.getUTCMonth() === month - 1; d = addDays(d, 1)) {
    if (!isWeekend(d) && !off.has(iso(d))) days.push(iso(d));
  }
  return days;
}
