/** Additions and deductions (ADR-0081); every amount is worked out by hand in the comments. */
import { describe, expect, it } from 'vitest';
import { calculatePay, PayInputError, type PayInput } from './payroll-calc';
import {
  agreedSupplements,
  itemsInAverage,
  PAY_ITEM_KINDS,
  PAY_ITEM_RULE,
  payItemsFor,
  type PayItemEntry,
  type PayItemKind,
} from './payroll-items';

const entry = (kind: PayItemKind, amount: string, over: Partial<PayItemEntry> = {}) => ({
  kind,
  amount,
  note: '',
  fromMonth: '2026-03',
  toMonth: '2026-03' as string | null,
  ...over,
});
/** 20 working days; 8,38 + 2,2 + 3,2 % from the employee; minimum 550,66; maximum 2 111,64. */
function pay(salary: string, entries: PayItemEntry[], workedDays = 20) {
  const input: PayInput = {
    workingDays: 20,
    periods: [{ baseSalary: salary, seniorityPercent: '0', hoursPerDay: 8, workedDays }],
    ...payItemsFor(entries, '2026-03', workedDays, 20),
    bornBefore1960: false,
    params: {
      social: {
        pensionBornBefore1960: { employer: '11.02', employee: '8.78' },
        pensionBornAfter1959: { employer: '8.22', employee: '6.58' },
        illnessMaternity: { employer: '2.1', employee: '1.4' },
        unemployment: { employer: '0.6', employee: '0.4' },
        universalPensionFund: { employer: '2.8', employee: '2.2' },
      },
      health: { employer: '4.8', employee: '3.2' },
      minInsurableIncome: '550.66',
      maxInsurableIncome: '2111.64',
      workAccidentRate: '0.4',
      guaranteedClaimsRate: '0',
      incomeTaxRate: '10',
    },
  };
  return calculatePay(input);
}

describe('pay items', () => {
  it('a bonus is insured and taxed; deductions come off the net', () => {
    const r = pay('1000', [
      entry('bonus', '200.00'),
      entry('garnishment', '150.00', { note: 'дело 12' }),
      entry('advance', '300.00'),
    ]);
    expect(r.gross).toBe('1200.00');
    expect(r.insurableIncome).toBe('1200.00');
    // 100.56 + 26.40 + 38.40 = 165.36; tax on 1034.64 → 103.46; net 931.18; payable − 450
    expect(r.employeeContributions).toBe('165.36');
    expect(r.tax).toBe('103.46');
    expect(r.net).toBe('931.18');
    expect(r.payable).toBe('481.18');
    expect(r.lines.filter((l) => l.code.startsWith('deduction')).map((l) => l.code)).toEqual([
      'deduction_garnishment1',
      'deduction_advance2',
    ]);
    expect(r.lines.find((l) => l.code === 'deduction_garnishment1')?.label).toBe('Запор: дело 12');
  });

  it('an indemnity for unused leave is taxed, not insured', () => {
    const r = pay('1000', [entry('indemnity_leave', '200.00')]);
    expect(r.insurableIncome).toBe('1000.00');
    // 83.80 + 22 + 32 = 137.80; tax on 1200 − 137.80 = 1062.20 → 106.22
    expect(r.employeeContributions).toBe('137.80');
    expect(r.tax).toBe('106.22');
    expect(r.net).toBe('955.98');
  });

  it('an indemnity at retirement and aid for treatment: neither', () => {
    for (const kind of ['indemnity_retirement', 'aid_treatment'] as const) {
      const r = pay('1000', [entry(kind, '2000.00')]);
      expect(r.insurableIncome).toBe('1000.00');
      // tax on 862.20 → 86.22; net 3000 − 137.80 − 86.22
      expect(r.tax).toBe('86.22');
      expect(r.net).toBe('2775.98');
    }
  });

  it('money from social expenses is insured on top of the minimum (НЕВДПОВ, чл. 2, ал. 5)', () => {
    // 400 is below 550.66: the minimum applies, and the 100 is added to it.
    expect(pay('400', [entry('social_cash', '100.00')]).insurableIncome).toBe('650.66');
    // A bonus is remuneration: 500 in all, still below the minimum.
    expect(pay('400', [entry('bonus', '100.00')]).insurableIncome).toBe('550.66');
  });

  it('a permanent supplement is paid for the days worked', () => {
    const r = pay('1000', [entry('permanent', '100.00')], 15);
    const l = r.lines.find((x) => x.code === 'item1');
    expect(l?.amount).toBe('75.00');
    expect(l?.label).toBe('Постоянна добавка (15 от 20 дни)');
  });

  it('deductions above the net are refused', () => {
    expect(() => pay('1000', [entry('garnishment', '900.00')])).toThrow(PayInputError);
  });

  it('applies from its first to its last month', () => {
    const open = entry('loan', '50.00', { fromMonth: '2026-02', toMonth: null });
    const n = (month: string, x: PayItemEntry) => payItemsFor([x], month, 20, 20).deductions.length;
    expect([n('2026-01', open), n('2026-02', open), n('2027-05', open)]).toEqual([0, 1, 1]);
    const closed = { ...open, toMonth: '2026-04' };
    expect([n('2026-04', closed), n('2026-05', closed)]).toEqual([1, 0]);
  });

  it('averages: permanent supplements in both, substitution only for leave, a bonus in none', () => {
    const all = [
      entry('permanent', '100.00'),
      entry('substitution', '40.00'),
      entry('bonus', '500.00'),
      entry('advance', '30.00'),
    ];
    // 100 × 10/20 = 50
    expect(itemsInAverage(all, '2026-03', 'leave', 10, 20)).toBe('90.00');
    expect(itemsInAverage(all, '2026-03', 'sick', 10, 20)).toBe('50.00');
    expect(itemsInAverage(all, '2026-04', 'leave', 10, 20)).toBe('0.00');
    expect(agreedSupplements(all, '2026-03')).toBe('100.00');
  });

  it('every kind names its basis; what is not insured or taxed says by which text', () => {
    for (const kind of PAY_ITEM_KINDS) {
      const r = PAY_ITEM_RULE[kind];
      expect(r.basis).toMatch(/чл\. \d+/);
      if (r.group === 'deduction') continue;
      if (!r.insurable) expect(r.basis, kind).toContain('НЕВДПОВ');
      if (!r.taxable) expect(r.basis, kind).toContain('ЗДДФЛ, чл. 24, ал. 2');
    }
  });
});
