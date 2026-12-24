/**
 * Civil contract examples worked out by hand from the texts (ADR-0048). Rates: the 2026 values
 * in legal_parameter. Every expected amount is computed in the comment above it.
 */
import { describe, expect, it } from 'vitest';
import {
  calculateCivilPay,
  CivilPayInputError,
  withholdsCivilTax,
  type CivilPayInput,
} from './payroll-civil';

const params = {
  expenseRate: '25',
  minWageMonthly: '620.20',
  maxInsurableIncome: '2111.64',
  social: {
    pensionBornBefore1960: { employer: '11.02', employee: '8.78' },
    pensionBornAfter1959: { employer: '8.22', employee: '6.58' },
    illnessMaternity: { employer: '2.1', employee: '1.4' },
    unemployment: { employer: '0.6', employee: '0.4' },
    universalPensionFund: { employer: '2.8', employee: '2.2' },
  },
  health: { employer: '4.8', employee: '3.2' },
  incomeTaxRate: '10',
};
const input = (over: Partial<CivilPayInput>): CivilPayInput => ({
  payments: [{ amount: '1000', withholdTax: true }],
  insuredElsewhere: false,
  otherInsurableIncome: '0',
  bornBefore1960: false,
  params,
  ...over,
});
const at = (r: ReturnType<typeof calculateCivilPay>, code: string) =>
  r.lines.find((l) => l.code === code)?.amount;

describe('civil contracts (ЗДДФЛ, чл. 29 и 43; КСО, чл. 4, ал. 3, т. 5 и 6)', () => {
  it('1000 €: 25 % expenses, pension and health on 750, advance tax', () => {
    const r = calculateCivilPay(input({}));
    // 1000 × 25 % = 250; 750 ≥ 620.20 → insured (т. 5)
    expect(r.expenses).toBe('250.00');
    expect(r.taxable).toBe('750.00');
    expect(r.insured).toBe(true);
    expect(r.insurableIncome).toBe('750.00');
    // 750 × 6.58 % = 49.35; × 2.2 % = 16.50; × 3.2 % = 24.00 → 89.85
    expect(at(r, 'employee_pension')).toBe('49.35');
    expect(at(r, 'employee_upf')).toBe('16.50');
    expect(at(r, 'employee_health')).toBe('24.00');
    expect(r.employeeContributions).toBe('89.85');
    // 750 × 8.22 % = 61.65; × 2.8 % = 21.00; × 4.8 % = 36.00 → 118.65
    expect(r.employerContributions).toBe('118.65');
    // No illness, unemployment or work accident lines: pension only.
    expect(r.lines.some((l) => /заболяване|Безработица|злополука/u.test(l.label))).toBe(false);
    // (750 − 89.85) = 660.15 × 10 % = 66.015 → 66.02
    expect(r.taxBase).toBe('660.15');
    expect(r.tax).toBe('66.02');
    // 1000 − 89.85 − 66.02
    expect(r.net).toBe('844.13');
  });

  it('below the minimum wage after expenses and not insured elsewhere: tax only', () => {
    // 800 × 75 % = 600 < 620.20
    const r = calculateCivilPay(input({ payments: [{ amount: '800', withholdTax: true }] }));
    expect(r.insured).toBe(false);
    expect(r.insurableIncome).toBe('0.00');
    expect(r.employeeContributions).toBe('0.00');
    expect(r.employerContributions).toBe('0.00');
    expect(r.tax).toBe('60.00');
    expect(r.net).toBe('740.00');
  });

  it('insured elsewhere: contributions whatever the amount (т. 6)', () => {
    const r = calculateCivilPay(
      input({ payments: [{ amount: '800', withholdTax: true }], insuredElsewhere: true }),
    );
    // 600 × 6.58 % = 39.48; × 2.2 % = 13.20; × 3.2 % = 19.20 → 71.88
    expect(r.employeeContributions).toBe('71.88');
    // (600 − 71.88) × 10 % = 52.812 → 52.81
    expect(r.tax).toBe('52.81');
    expect(r.net).toBe('675.31');
  });

  it('with other insurable income only the room up to the maximum is insured', () => {
    const r = calculateCivilPay(input({ insuredElsewhere: true, otherInsurableIncome: '2000' }));
    // 2111.64 − 2000 = 111.64: × 6.58 % = 7.3459 → 7.35; × 2.2 % = 2.4561 → 2.46; × 3.2 % = 3.5725 → 3.57
    expect(r.insurableIncome).toBe('111.64');
    expect(r.employeeContributions).toBe('13.38');
  });

  it('two payments in the month count together for the minimum wage', () => {
    // 500 + 400 = 900 → 675 ≥ 620.20 → insured; alone each would be below
    const r = calculateCivilPay(
      input({
        payments: [
          { amount: '500', withholdTax: true },
          { amount: '400', withholdTax: true },
        ],
      }),
    );
    expect(r.insured).toBe(true);
    expect(r.insurableIncome).toBe('675.00');
  });

  it('born before 1960: pension at 8.78 % and no УПФ', () => {
    const r = calculateCivilPay(input({ bornBefore1960: true }));
    // 750 × 8.78 % = 65.85; employer 750 × 11.02 % = 82.65
    expect(at(r, 'employee_pension')).toBe('65.85');
    expect(at(r, 'employee_upf')).toBeUndefined();
    expect(at(r, 'employer_pension')).toBe('82.65');
  });

  it('no withholding: self-insured or fourth quarter without a request', () => {
    const r = calculateCivilPay(input({ payments: [{ amount: '1000', withholdTax: false }] }));
    expect(r.tax).toBe('0.00');
    expect(r.net).toBe('910.15');
    expect(withholdsCivilTax('2026-09-30', false, false)).toBe(true);
    expect(withholdsCivilTax('2026-10-01', false, false)).toBe(false);
    expect(withholdsCivilTax('2026-10-01', false, true)).toBe(true);
    expect(withholdsCivilTax('2026-03-01', true, true)).toBe(false);
  });

  it('refuses bad input', () => {
    expect(() => calculateCivilPay(input({ payments: [] }))).toThrow(CivilPayInputError);
    expect(() =>
      calculateCivilPay(input({ payments: [{ amount: '0', withholdTax: true }] })),
    ).toThrow(CivilPayInputError);
  });
});
