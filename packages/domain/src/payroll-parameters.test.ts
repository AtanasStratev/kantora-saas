import { describe, expect, it } from 'vitest';
import {
  AccidentRateTable,
  laborCodeNonWorkingDays,
  MinIncomeTable,
  minInsurableIncome,
  orthodoxEaster,
  workAccidentRate,
  workingDays,
} from './payroll-parameters';

describe('calendar (КТ, чл. 154)', () => {
  it('orthodox Easter', () => {
    expect(orthodoxEaster(2025)).toBe('2025-04-20');
    expect(orthodoxEaster(2026)).toBe('2026-04-12');
    expect(orthodoxEaster(2027)).toBe('2027-05-02');
  });

  it('2026: holidays, weekend holidays moved by ал. 2, 1 November not for employees', () => {
    expect(laborCodeNonWorkingDays(2026).map((d) => d.date)).toEqual([
      '2026-01-01',
      '2026-03-03',
      '2026-04-10',
      '2026-04-11',
      '2026-04-12',
      '2026-04-13',
      '2026-05-01',
      '2026-05-06',
      '2026-05-24',
      '2026-05-25', // 24 May is a Sunday
      '2026-09-06',
      '2026-09-07', // 6 September is a Sunday
      '2026-09-22',
      '2026-12-24',
      '2026-12-25',
      '2026-12-26',
      '2026-12-28', // 26 December is a Saturday
    ]);
  });

  it('2027: a weekend holiday next to Easter moves past Easter Monday', () => {
    const days = laborCodeNonWorkingDays(2027).map((d) => d.date);
    // 1 May is a Saturday, Easter is 2 May, Easter Monday 3 May → 4 May.
    expect(days).toContain('2027-05-04');
    // 25 and 26 December are Saturday and Sunday → 27 and 28 December.
    expect(days.filter((d) => d >= '2027-12-24')).toEqual([
      '2027-12-24',
      '2027-12-25',
      '2027-12-26',
      '2027-12-27',
      '2027-12-28',
    ]);
  });

  it('working days of a month', () => {
    const off = [
      ...laborCodeNonWorkingDays(2026),
      { date: '2026-01-02', name: 'неприсъствен', basis: 'РМС' },
    ];
    expect(workingDays(2026, 1, off)).toHaveLength(20);
    expect(workingDays(2026, 2, off)).toHaveLength(20);
    expect(workingDays(2026, 4, off)).toHaveLength(20);
    expect(workingDays(2026, 12, off)).toHaveLength(20);
    expect(workingDays(2026, 1, off)[0]).toBe('2026-01-05');
  });
});

describe('tables of the budget law', () => {
  const groups = Array.from({ length: 9 }, (_, i) => `група ${i + 1}`);
  const income = MinIncomeTable.parse({
    currency: 'EUR',
    groups,
    rows: [
      { n: 1, label: 'А', amounts: Array(9).fill('620.20') },
      { n: 2, label: 'Б', amounts: ['959.00', null, null, null, null, null, null, null, null] },
    ],
  });
  it('minimum insurable income by row and group', () => {
    expect(minInsurableIncome(income, 1, 9)).toBe('620.20');
    expect(minInsurableIncome(income, 2, 1)).toBe('959.00');
    expect(minInsurableIncome(income, 2, 2)).toBeNull();
    expect(minInsurableIncome(income, 3, 1)).toBeNull();
    expect(minInsurableIncome(income, 1, 10)).toBeNull();
  });

  it('work-accident rate by КИД-2025 division', () => {
    const t = AccidentRateTable.parse({
      classification: 'КИД-2025',
      rows: [{ kid: '69', name: 'Юридически и счетоводни дейности', rate: '0.4' }],
    });
    expect(workAccidentRate(t, '69')).toBe('0.4');
    expect(workAccidentRate(t, '70')).toBeNull();
  });

  it('rejects malformed tables', () => {
    expect(MinIncomeTable.safeParse({ currency: 'EUR', groups, rows: [] }).success).toBe(false);
    expect(
      MinIncomeTable.safeParse({
        currency: 'EUR',
        groups,
        rows: [{ n: 1, label: 'А', amounts: ['620.2'] }],
      }).success,
    ).toBe(false);
  });
});
