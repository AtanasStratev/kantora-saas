/**
 * The payroll register of a month (docs/phase7-plan.md step 7, ADR-0049): one slip per labour
 * contract and one per person paid under civil contracts. The register's totals are the sums
 * of the slips: computed here, in one place, and tested.
 */
import Decimal from 'decimal.js';
import { z } from 'zod';
import { toMoneyString } from './rounding';

const Money = z.string().regex(/^-?\d+\.\d{2}$/);

export const PayrollSlipData = z.object({
  kind: z.enum(['labor', 'civil']),
  employeeName: z.string().min(1).max(200),
  contractLabel: z.string().max(200),
  /** What the slip covers, e.g. the days worked or the payments of the month. */
  summary: z.string().max(1000),
  gross: Money,
  insurableIncome: Money,
  employeeContributions: Money,
  employerContributions: Money,
  tax: Money,
  net: Money,
  payable: Money,
  lines: z
    .array(z.object({ code: z.string(), label: z.string(), amount: Money, basis: z.string() }))
    .max(200),
  /** Missing in slips calculated before ADR-0082. */
  warnings: z.array(z.string()).max(20).optional(),
});
export type PayrollSlipData = z.infer<typeof PayrollSlipData>;

export const TOTAL_FIELDS = [
  'gross',
  'insurableIncome',
  'employeeContributions',
  'employerContributions',
  'tax',
  'net',
  'payable',
] as const;
export type PayrollTotals = Record<(typeof TOTAL_FIELDS)[number], string>;

export function payrollTotals(slips: readonly PayrollSlipData[]): PayrollTotals {
  const out = {} as PayrollTotals;
  for (const f of TOTAL_FIELDS) {
    out[f] = toMoneyString(slips.reduce((s, x) => s.plus(x[f]), new Decimal(0)));
  }
  return out;
}

export const PAYROLL_STATUS_LABEL = {
  draft: 'чернова',
  approved: 'одобрена',
  superseded: 'заменена',
} as const;
