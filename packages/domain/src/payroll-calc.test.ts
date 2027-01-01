/**
 * Payroll examples worked out by hand from the texts (ADR-0046). Rates: the 2026 values in
 * legal_parameter (ADR-0045). Every expected amount is computed in the comment above it.
 */
import { describe, expect, it } from 'vitest';
import {
  bornBefore1960,
  calculatePay,
  childReliefRefs,
  monthlyChildRelief,
  PayInputError,
  workingDaysBetween,
  type PayInput,
} from './payroll-calc';
import { laborCodeNonWorkingDays, workingDays } from './payroll-parameters';

const social = {
  pensionBornBefore1960: { employer: '11.02', employee: '8.78' },
  pensionBornAfter1959: { employer: '8.22', employee: '6.58' },
  illnessMaternity: { employer: '2.1', employee: '1.4' },
  unemployment: { employer: '0.6', employee: '0.4' },
  universalPensionFund: { employer: '2.8', employee: '2.2' },
};
const jan = {
  social,
  health: { employer: '4.8', employee: '3.2' },
  minInsurableIncome: '550.66',
  maxInsurableIncome: '2111.64',
  workAccidentRate: '0.4',
  guaranteedClaimsRate: '0',
  incomeTaxRate: '10',
  minWageMonthly: '620.20',
};
const input = (over: Partial<PayInput>): PayInput => ({
  workingDays: 20,
  periods: [{ baseSalary: '2000', seniorityPercent: '3', hoursPerDay: 8, workedDays: 20 }],
  items: [],
  deductions: [],
  bornBefore1960: false,
  params: jan,
  ...over,
});
const amount = (r: ReturnType<typeof calculatePay>, code: string) =>
  r.lines.find((l) => l.code === code)?.amount;

describe('calculatePay', () => {
  it('full month, born after 1959, between the minimum and the maximum', () => {
    const r = calculatePay(input({}));
    // 2000 + 3 % = 2060.00
    expect(r.gross).toBe('2060.00');
    expect(r.insurableIncome).toBe('2060.00');
    // ДОО 6.58 + 1.4 + 0.4 = 8.38 % → 172.628 → 172.63; УПФ 2.2 % → 45.32; health 3.2 % → 65.92
    expect(amount(r, 'employee_doo')).toBe('172.63');
    expect(amount(r, 'employee_upf')).toBe('45.32');
    expect(amount(r, 'employee_health')).toBe('65.92');
    expect(r.employeeContributions).toBe('283.87');
    // 8.22 + 2.1 + 0.6 = 10.92 % → 224.952 → 224.95; ТЗПБ 0.4 % → 8.24; УПФ 2.8 % → 57.68;
    // health 4.8 % → 98.88; ГВРС 0
    expect(amount(r, 'employer_doo')).toBe('224.95');
    expect(amount(r, 'employer_tzpb')).toBe('8.24');
    expect(amount(r, 'employer_gvrs')).toBe('0.00');
    expect(r.employerContributions).toBe('389.75');
    // 2060 − 283.87 = 1776.13; 10 % → 177.613 → 177.61; net 2060 − 283.87 − 177.61
    expect(r.taxBase).toBe('1776.13');
    expect(r.tax).toBe('177.61');
    expect(r.net).toBe('1598.52');
    expect(r.payable).toBe('1598.52');
    expect(r.lines.every((l) => l.basis.length > 0)).toBe(true);
    expect(r.lines.find((l) => l.code === 'employee_doo')?.basis).toContain('8,38 %');
    expect(r.lines.find((l) => l.code === 'insurable')?.basis).toMatch(/2\s111,64 €/u);
  });

  it('above the maximum, born before 1960: no УПФ, contributions on 2 111,64', () => {
    const r = calculatePay(
      input({
        bornBefore1960: true,
        periods: [{ baseSalary: '3000', seniorityPercent: '0', hoursPerDay: 8, workedDays: 20 }],
      }),
    );
    expect(r.insurableIncome).toBe('2111.64');
    expect(r.lines.some((l) => l.code === 'seniority')).toBe(false);
    // 8.78 + 1.4 + 0.4 = 10.58 % → 223.411512 → 223.41; health 67.57248 → 67.57
    expect(amount(r, 'employee_doo')).toBe('223.41');
    expect(amount(r, 'employee_upf')).toBe('0.00');
    expect(r.employeeContributions).toBe('290.98');
    // 11.02 + 2.1 + 0.6 = 13.72 % → 289.717008 → 289.72
    expect(amount(r, 'employer_doo')).toBe('289.72');
    // 3000 − 290.98 = 2709.02 → 270.902 → 270.90
    expect(r.tax).toBe('270.90');
    expect(r.net).toBe('2438.12');
  });

  it('part time, hired mid-month, below the minimum for the days and hours', () => {
    const off = laborCodeNonWorkingDays(2026);
    const aug = workingDays(2026, 8, off);
    expect(aug).toHaveLength(21);
    const worked = workingDaysBetween(aug, '2026-08-17', null);
    expect(worked).toBe(11);
    const r = calculatePay(
      input({
        workingDays: aug.length,
        periods: [{ baseSalary: '400', seniorityPercent: '0', hoursPerDay: 4, workedDays: worked }],
        params: { ...jan, minInsurableIncome: '936.00', maxInsurableIncome: '2300' },
      }),
    );
    // 400 × 11 / 21 = 209.5238 → 209.52
    expect(r.gross).toBe('209.52');
    // minimum: 936 × 4/8 × 11/21 = 245.142857 → 245.14
    expect(r.insurableIncome).toBe('245.14');
    // 8.38 % → 20.542732 → 20.54; 2.2 % → 5.39308 → 5.39; 3.2 % → 7.84448 → 7.84
    expect(r.employeeContributions).toBe('33.77');
    // 209.52 − 33.77 = 175.75 → 17.575 → 17.58
    expect(r.tax).toBe('17.58');
    expect(r.net).toBe('158.17');
  });

  it('a salary change in the month is pro rata by days; items and deductions', () => {
    const r = calculatePay(
      input({
        periods: [
          { baseSalary: '1500', seniorityPercent: '1.2', hoursPerDay: 8, workedDays: 10 },
          { baseSalary: '1800', seniorityPercent: '1.2', hoursPerDay: 8, workedDays: 10 },
        ],
        items: [
          { label: 'Бонус', amount: '100', insurable: true, taxable: true, basis: 'x' },
          { label: 'Ваучери за храна', amount: '50', insurable: false, taxable: false, basis: 'x' },
        ],
        deductions: [{ label: 'Запор', amount: '200', basis: 'x', target: 'garnishment' }],
      }),
    );
    // 750 + 900 = 1650.00; seniority 1.2 % → 9 + 10.8 = 19.80
    expect(amount(r, 'base')).toBe('1650.00');
    expect(amount(r, 'seniority')).toBe('19.80');
    // gross 1650 + 19.80 + 100 + 50 = 1819.80; insurable without the vouchers: 1769.80
    expect(r.gross).toBe('1819.80');
    expect(r.insurableIncome).toBe('1769.80');
    // 8.38 % → 148.30924 → 148.31; 2.2 % → 38.9356 → 38.94; 3.2 % → 56.6336 → 56.63
    expect(r.employeeContributions).toBe('243.88');
    // taxable 1769.80 − 243.88 = 1525.92 → 152.592 → 152.59
    expect(r.tax).toBe('152.59');
    // net 1819.80 − 243.88 − 152.59 = 1423.33; payable − 200
    expect(r.net).toBe('1423.33');
    expect(r.payable).toBe('1223.33');
  });

  it('no days worked: no minimum income', () => {
    const r = calculatePay(
      input({
        periods: [{ baseSalary: '2000', seniorityPercent: '0', hoursPerDay: 8, workedDays: 0 }],
      }),
    );
    expect(r.insurableIncome).toBe('0.00');
    expect(r.net).toBe('0.00');
  });

  it('refuses impossible input', () => {
    const bad = (over: Partial<PayInput>) => () => calculatePay(input(over));
    expect(
      bad({
        periods: [{ baseSalary: '1', seniorityPercent: '0', hoursPerDay: 8, workedDays: 21 }],
      }),
    ).toThrow(PayInputError);
    expect(bad({ workingDays: 0 })).toThrow('Месецът няма работни дни.');
    expect(
      bad({ periods: [{ baseSalary: '1', seniorityPercent: '0', hoursPerDay: 9, workedDays: 1 }] }),
    ).toThrow('КТ, чл. 136');
    expect(
      bad({ items: [{ label: 'X', amount: '-5', insurable: true, taxable: true, basis: 'x' }] }),
    ).toThrow('„X“');
  });

  it('born before 1960 is decided by the date', () => {
    expect(bornBefore1960('1959-12-31')).toBe(true);
    expect(bornBefore1960('1960-01-01')).toBe(false);
  });
});

describe('advance relief for children (ЗДБРБ 2026, ПЗР § 3, ал. 4–7)', () => {
  const noSeniority = [
    { baseSalary: '2000', seniorityPercent: '0', hoursPerDay: 8, workedDays: 20 },
  ];
  it('lowers what the tax is computed on; the tax base stays', () => {
    // 2000 → employee 275.60, base 1724.40; − 255.65 = 1468.75; 10 % = 146.875 → 146.88
    const r = calculatePay(
      input({
        periods: noSeniority,
        childRelief: { amount: '255.65', basis: '§ 3, ал. 4, т. 1', refs: childReliefRefs(2026) },
      }),
    );
    expect(r.taxBase).toBe('1724.40');
    expect(amount(r, 'child_relief')).toBe('255.65');
    expect(amount(r, 'taxed_base')).toBe('1468.75');
    expect(r.tax).toBe('146.88');
    // 2000 − 275.60 − 146.88
    expect(r.net).toBe('1577.52');
  });
  it('up to the base (§ 3, ал. 6)', () => {
    const r = calculatePay(
      input({
        periods: noSeniority,
        childRelief: { amount: '3000', basis: '§ 3, ал. 4', refs: childReliefRefs(2026) },
      }),
    );
    expect(amount(r, 'child_relief')).toBe('1724.40');
    expect(r.tax).toBe('0.00');
    expect(r.lines.find((l) => l.code === 'child_relief')?.basis).toContain('(§ 3, ал. 6)');
  });
  it('from 2027 it cites ЗДДФЛ itself (ДВ бр. 110/2026)', () => {
    const refs = childReliefRefs(2027);
    const r = calculatePay(
      input({ periods: noSeniority, childRelief: { amount: '3000', basis: refs.amount, refs } }),
    );
    const basis = (code: string) => r.lines.find((l) => l.code === code)?.basis;
    expect(basis('child_relief')).toBe(
      'ЗДДФЛ, чл. 22г¹, ал. 1, т. 1; до размера на основата (чл. 22г¹, ал. 3)',
    );
    expect(basis('taxed_base')).toContain('(чл. 22г¹, ал. 4)');
  });
  it('monthly amounts by children', () => {
    const a = { one: '255.65', two: '511.29', three: '766.94', disabledChild: '511.29' };
    expect(monthlyChildRelief(1, 0, a)).toBe('255.65');
    expect(monthlyChildRelief(3, 0, a)).toBe('766.94');
    // two children, one of them with a disability: 511.29 + 511.29
    expect(monthlyChildRelief(2, 1, a)).toBe('1022.58');
    expect(monthlyChildRelief(0, 0, a)).toBe('0.00');
  });
});
