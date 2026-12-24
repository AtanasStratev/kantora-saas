import {
  AccidentRateTable,
  MinIncomeTable,
  NonWorkingDays,
  SocialRates,
  Split,
  type CalendarDay,
} from '@kantora/domain';
import type { Pool } from 'pg';
import { z } from 'zod';

/**
 * The payroll parameters in force on a day (ADR-0045), read from `legal_parameter` and
 * checked against their shapes. A missing parameter is reported by key: the payroll for
 * such a month is refused rather than computed from older numbers.
 */
export type PayrollParameters = {
  on: string;
  minWageMonthly: string;
  minWageHourly: string;
  maxInsurableIncome: string;
  guaranteedClaimsRate: string;
  incomeTaxRate: string;
  civilContractExpenseRate: string;
  minSelfInsured: string;
  sickPayEmployerPercent: string;
  sickPayEmployerDays: number;
  annualLeaveMinDays: number;
  unpaidLeaveServiceDays: number;
  social: SocialRates;
  health: Split;
  minIncome: MinIncomeTable;
  workAccident: AccidentRateTable;
  nonWorkingDays: CalendarDay[];
  sources: Record<string, { validFrom: string; validTo: string | null; ref: string }>;
};

const NUMERIC = {
  minWageMonthly: 'min_wage_monthly',
  minWageHourly: 'min_wage_hourly',
  maxInsurableIncome: 'max_insurable_income',
  guaranteedClaimsRate: 'guaranteed_claims_rate',
  incomeTaxRate: 'income_tax_rate',
  civilContractExpenseRate: 'civil_contract_expense_rate',
  minSelfInsured: 'min_insurable_income_self_insured',
  sickPayEmployerPercent: 'sick_pay_employer_percent',
  sickPayEmployerDays: 'sick_pay_employer_days',
  annualLeaveMinDays: 'annual_leave_min_days',
  unpaidLeaveServiceDays: 'unpaid_leave_service_days',
} as const;
const JSON_KEYS = {
  social: ['social_contribution_rates', SocialRates],
  health: ['health_contribution_rate', Split],
  minIncome: ['min_insurable_income_table', MinIncomeTable],
  workAccident: ['work_accident_rate_table', AccidentRateTable],
  nonWorkingDays: ['non_working_days', NonWorkingDays],
} as const;

export const PAYROLL_PARAMETER_KEYS = [
  ...Object.values(NUMERIC),
  ...Object.values(JSON_KEYS).map(([k]) => k),
];

export async function payrollParametersOn(
  pool: Pool,
  on: string,
): Promise<{ ok: true; params: PayrollParameters } | { ok: false; missing: string[] }> {
  const r = await pool.query<{
    key: string;
    v: string | null;
    j: unknown;
    valid_from: string;
    valid_to: string | null;
    source_ref: string;
  }>(
    `SELECT key, value_numeric::text AS v, value_json AS j, valid_from::text, valid_to::text,
            source_ref
     FROM app.legal_parameter
     WHERE key = ANY($1) AND valid_from <= $2::date AND (valid_to IS NULL OR $2::date <= valid_to)`,
    [PAYROLL_PARAMETER_KEYS, on],
  );
  const by = new Map(r.rows.map((x) => [x.key, x]));
  const missing = PAYROLL_PARAMETER_KEYS.filter((k) => !by.has(k));
  if (missing.length > 0) return { ok: false, missing };
  const num = (k: string) => {
    const v = by.get(k)?.v;
    if (v == null) throw new Error(`„${k}“ не е числов параметър.`);
    return v.includes('.') ? v.replace(/0+$/, '').replace(/\.$/, '') : v;
  };
  const json = <T>(k: string, schema: z.ZodType<T>): T => schema.parse(by.get(k)?.j);
  const nwd = json('non_working_days', NonWorkingDays);
  return {
    ok: true,
    params: {
      on,
      minWageMonthly: num(NUMERIC.minWageMonthly),
      minWageHourly: num(NUMERIC.minWageHourly),
      maxInsurableIncome: num(NUMERIC.maxInsurableIncome),
      guaranteedClaimsRate: num(NUMERIC.guaranteedClaimsRate),
      incomeTaxRate: num(NUMERIC.incomeTaxRate),
      civilContractExpenseRate: num(NUMERIC.civilContractExpenseRate),
      minSelfInsured: num(NUMERIC.minSelfInsured),
      sickPayEmployerPercent: num(NUMERIC.sickPayEmployerPercent),
      sickPayEmployerDays: Number(num(NUMERIC.sickPayEmployerDays)),
      annualLeaveMinDays: Number(num(NUMERIC.annualLeaveMinDays)),
      unpaidLeaveServiceDays: Number(num(NUMERIC.unpaidLeaveServiceDays)),
      social: json('social_contribution_rates', SocialRates),
      health: json('health_contribution_rate', Split),
      minIncome: json('min_insurable_income_table', MinIncomeTable),
      workAccident: json('work_accident_rate_table', AccidentRateTable),
      nonWorkingDays: nwd.days,
      sources: Object.fromEntries(
        r.rows.map((x) => [
          x.key,
          { validFrom: x.valid_from, validTo: x.valid_to, ref: x.source_ref },
        ]),
      ),
    },
  };
}

/**
 * The non-working days of each year asked for, from the seeded calendars (ADR-0045).
 * A year without a calendar is reported: working days are never guessed.
 */
export async function calendarsFor(
  pool: Pool,
  years: readonly number[],
): Promise<
  | { ok: true; isWorkingDay: (day: string) => boolean; yearDays: (y: number) => string[] }
  | { ok: false; missing: number[] }
> {
  const want = [...new Set(years)].sort();
  const r = await pool.query<{ y: number; j: unknown }>(
    `SELECT extract(year FROM valid_from)::int AS y, value_json AS j FROM app.legal_parameter
     WHERE key = 'non_working_days' AND extract(year FROM valid_from)::int = ANY($1)`,
    [want],
  );
  const by = new Map(
    r.rows.map((x) => [x.y, new Set(NonWorkingDays.parse(x.j).days.map((d) => d.date))]),
  );
  const missing = want.filter((y) => !by.has(y));
  if (missing.length > 0) return { ok: false, missing };
  const isWorkingDay = (day: string) => {
    const off = by.get(Number(day.slice(0, 4)));
    if (!off) throw new Error(`Няма календар за ${day.slice(0, 4)} г.`);
    const w = new Date(`${day}T00:00:00Z`).getUTCDay();
    return w !== 0 && w !== 6 && !off.has(day);
  };
  const yearDays = (y: number) => {
    const out: string[] = [];
    for (let t = Date.UTC(y, 0, 1); new Date(t).getUTCFullYear() === y; t += 86_400_000) {
      const day = new Date(t).toISOString().slice(0, 10);
      if (isWorkingDay(day)) out.push(day);
    }
    return out;
  };
  return { ok: true, isWorkingDay, yearDays };
}
