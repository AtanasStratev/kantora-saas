/** Leave and sick days, worked out by hand (ADR-0047). */
import { describe, expect, it } from 'vitest';
import {
  averageDailyForLeave,
  averageDailyForSick,
  classifyDays,
  leaveBalance,
  overlapping,
  type Absence,
} from './payroll-absence';
import { calculatePay, type PayInput } from './payroll-calc';
import { laborCodeNonWorkingDays } from './payroll-parameters';
import { roundHalfUp } from './rounding';

/** The average is not rounded (ADR-0047); compared here to the cent. */
const cents = (v: string) => roundHalfUp(v).toFixed(2);

const off = new Set([...laborCodeNonWorkingDays(2026).map((d) => d.date), '2026-01-02']);
const isWorking = (day: string) => {
  const w = new Date(`${day}T00:00:00Z`).getUTCDay();
  return w !== 0 && w !== 6 && !off.has(day);
};
const abs = (kind: Absence['kind'], from: string, to: string, continuesPrevious = false) => ({
  id: `${from}`,
  kind,
  from,
  to,
  continuesPrevious,
});

describe('days of absences', () => {
  it('the first two working days of a sick sheet are the employer’s; a continuation has none', () => {
    const m = classifyDays(
      [abs('sick', '2026-01-07', '2026-01-13'), abs('sick', '2026-01-14', '2026-01-16', true)],
      isWorking,
      2,
    );
    expect([...m.entries()]).toEqual([
      ['2026-01-07', 'sick_employer'],
      ['2026-01-08', 'sick_employer'],
      ['2026-01-09', 'sick_noi'],
      ['2026-01-12', 'sick_noi'],
      ['2026-01-13', 'sick_noi'],
      ['2026-01-14', 'sick_noi'],
      ['2026-01-15', 'sick_noi'],
      ['2026-01-16', 'sick_noi'],
    ]);
  });

  it('leave counts only working days (Easter and weekends are not leave)', () => {
    const m = classifyDays([abs('paid_leave', '2026-04-08', '2026-04-15')], isWorking, 2);
    expect([...m.keys()]).toEqual(['2026-04-08', '2026-04-09', '2026-04-14', '2026-04-15']);
  });

  it('finds overlapping absences', () => {
    expect(
      overlapping([
        abs('sick', '2026-01-07', '2026-01-13'),
        abs('paid_leave', '2026-01-13', '2026-01-14'),
      ]),
    ).toBe(true);
    expect(
      overlapping([
        abs('sick', '2026-01-07', '2026-01-12'),
        abs('paid_leave', '2026-01-13', '2026-01-14'),
      ]),
    ).toBe(false);
  });
});

describe('average daily gross', () => {
  it('leave: the base month corrected by working days (НСОРЗ, чл. 18, ал. 2)', () => {
    // 2000 / 20 × 20 / 21 = 95.238 → 95.24
    const r = averageDailyForLeave({
      baseMonth: { label: 'февруари 2026', earned: '2000', workedDays: 20, workingDays: 20 },
      agreedMonthly: '2000',
      yearWorkingDays: 248,
      leaveMonthWorkingDays: 21,
      minWageMonthly: '620.20',
      fullTime: true,
    });
    expect(cents(r.daily)).toBe('95.24');
    // The pay is rounded once: 95.238095… × 5 = 476.19 (not 95.24 × 5 = 476.20), so a full
    // month with leave still adds up to the salary: 2000 × 16/21 = 1523.81 + 476.19 = 2000.00.
    const pay = calculatePay({
      workingDays: 21,
      periods: [
        {
          baseSalary: '2000',
          seniorityPercent: '0',
          hoursPerDay: 8,
          workedDays: 16,
          paidLeaveDays: 5,
        },
      ],
      items: [],
      deductions: [],
      bornBefore1960: false,
      absences: {
        paidLeave: { days: 5, daily: r.daily, basis: r.basis },
        sickEmployer: { percent: '70', parts: [] },
        sickNoiDays: 0,
        unpaidOwnDays: 0,
        unpaidEmployerDays: 0,
        minSelfInsured: '550.66',
      },
      params,
    });
    expect(pay.lines.find((l) => l.code === 'paid_leave')?.amount).toBe('476.19');
    expect(pay.gross).toBe('2000.00');
    expect(r.basis).toContain('КТ, чл. 177, ал. 1');
  });

  it('leave without a month of 10 days: agreed / average working days of the year', () => {
    // 2026: 261 weekdays − 13 weekday holidays = 248; 2000 × 12 / 248 = 96.774 → 96.77
    const r = averageDailyForLeave({
      baseMonth: null,
      agreedMonthly: '2000',
      yearWorkingDays: 248,
      leaveMonthWorkingDays: 21,
      minWageMonthly: '620.20',
      fullTime: true,
    });
    expect(cents(r.daily)).toBe('96.77');
    expect(r.basis).toContain('КТ, чл. 177, ал. 2');
  });

  it('leave: not below the minimum wage per day for a full day', () => {
    // 300 / 20 × 20 / 21 = 14.29 < 620.20 / 21 = 29.53
    const base = {
      baseMonth: { label: 'февруари 2026', earned: '300', workedDays: 20, workingDays: 20 },
      agreedMonthly: '300',
      yearWorkingDays: 248,
      leaveMonthWorkingDays: 21,
      minWageMonthly: '620.20',
    };
    expect(cents(averageDailyForLeave({ ...base, fullTime: true }).daily)).toBe('29.53');
    expect(cents(averageDailyForLeave({ ...base, fullTime: false }).daily)).toBe('14.29');
  });

  it('sick: the month of onset, not below the agreed', () => {
    const base = { monthLabel: 'януари 2026', agreedMonthly: '2000', workingDays: 20 };
    expect(cents(averageDailyForSick({ ...base, earned: '1000', workedDays: 10 }).daily)).toBe(
      '100.00',
    );
    expect(cents(averageDailyForSick({ ...base, earned: '900', workedDays: 10 }).daily)).toBe(
      '100.00',
    );
    expect(cents(averageDailyForSick({ ...base, earned: '1200', workedDays: 10 }).daily)).toBe(
      '120.00',
    );
    expect(cents(averageDailyForSick({ ...base, earned: '0', workedDays: 0 }).daily)).toBe(
      '100.00',
    );
  });
});

describe('leave balance', () => {
  it('days go to the oldest year first; an entered entitlement replaces the default', () => {
    const used = [
      ...classifyDays([abs('paid_leave', '2026-02-02', '2026-02-20')], isWorking, 2).keys(),
    ];
    expect(used).toHaveLength(15);
    const r = leaveBalance({
      startYear: 2025,
      endYear: 2026,
      annualDays: 20,
      entitlements: [{ year: 2025, days: 10 }],
      usedDays: used,
      asOf: '2026-12-24',
    });
    expect(r.years).toEqual([
      {
        year: 2025,
        entitled: 10,
        used: 10,
        remaining: 0,
        lapsesAfter: '2027-12-31',
        lapsed: false,
      },
      {
        year: 2026,
        entitled: 20,
        used: 5,
        remaining: 15,
        lapsesAfter: '2028-12-31',
        lapsed: false,
      },
    ]);
    expect(r.overdrawn).toBe(0);
  });

  it('a year lapses two years after its end (КТ, чл. 176а); too many days are overdrawn', () => {
    const r = leaveBalance({
      startYear: 2026,
      endYear: 2026,
      annualDays: 2,
      entitlements: [],
      usedDays: ['2026-03-02', '2026-03-03', '2026-03-04'],
      asOf: '2029-01-01',
    });
    expect(r.overdrawn).toBe(1);
    expect(r.years[0]?.lapsed).toBe(false);
    const r2 = leaveBalance({
      startYear: 2026,
      endYear: 2026,
      annualDays: 20,
      entitlements: [],
      usedDays: [],
      asOf: '2029-01-01',
    });
    expect(r2.years[0]?.lapsed).toBe(true);
  });
});

const params = {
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
  minWageMonthly: '620.20',
};
const none = { days: 0, daily: '0', basis: '' };

describe('pay with absences', () => {
  it('leave, employer sick days and a НОИ sick day in one month', () => {
    const input: PayInput = {
      workingDays: 20,
      periods: [
        {
          baseSalary: '2000',
          seniorityPercent: '0',
          hoursPerDay: 8,
          workedDays: 12,
          paidLeaveDays: 5,
        },
      ],
      items: [],
      deductions: [],
      bornBefore1960: false,
      absences: {
        paidLeave: { days: 5, daily: '100.00', basis: 'КТ, чл. 177' },
        sickEmployer: {
          percent: '70',
          parts: [{ days: 2, daily: '100.00', basis: 'КСО, чл. 40, ал. 5' }],
        },
        sickNoiDays: 1,
        unpaidOwnDays: 0,
        unpaidEmployerDays: 0,
        minSelfInsured: '550.66',
      },
      params,
    };
    const r = calculatePay(input);
    const at = (c: string) => r.lines.find((l) => l.code === c)?.amount;
    // base 2000 × 12/20 = 1200; leave 5 × 100 = 500; gross 1700
    expect(at('base')).toBe('1200.00');
    expect(at('paid_leave')).toBe('500.00');
    expect(r.gross).toBe('1700.00');
    // sick 2 × 70 % × 100 = 140, insurable 1700 + 140 = 1840
    expect(at('sick_employer1')).toBe('140.00');
    expect(r.insurableIncome).toBe('1840.00');
    // 8.38 % → 154.19; 2.2 % → 40.48; 3.2 % → 58.88
    expect(r.employeeContributions).toBe('253.55');
    // health for the НОИ day: 550.66 × 1/20 = 27.53; 4.8 % → 1.32
    expect(at('employer_health_sick')).toBe('1.32');
    // 200.93 + 7.36 + 0 + 51.52 + 88.32 + 1.32
    expect(r.employerContributions).toBe('349.45');
    // tax on 1700 − 253.55 = 1446.45 → 144.65 (the sick pay is not taxable)
    expect(r.tax).toBe('144.65');
    // 1700 + 140 − 253.55 − 144.65
    expect(r.net).toBe('1441.80');
  });

  it('unpaid leave at the employee’s request: health on half the minimum, employee pays', () => {
    const r = calculatePay({
      workingDays: 20,
      periods: [
        {
          baseSalary: '2000',
          seniorityPercent: '0',
          hoursPerDay: 8,
          workedDays: 15,
          paidLeaveDays: 0,
        },
      ],
      items: [],
      deductions: [],
      bornBefore1960: false,
      absences: {
        paidLeave: none,
        sickEmployer: { percent: '70', parts: [] },
        sickNoiDays: 0,
        unpaidOwnDays: 5,
        unpaidEmployerDays: 0,
        minSelfInsured: '550.66',
      },
      params,
    });
    // 550.66 × 0.5 × 5/20 = 68.83; 8 % → 5.51
    expect(r.lines.find((l) => l.code === 'employee_health_unpaid')?.amount).toBe('5.51');
    // 125.70 + 33.00 + 48.00 + 5.51
    expect(r.employeeContributions).toBe('212.21');
    expect(r.tax).toBe('128.78');
    expect(r.net).toBe('1159.01');
  });

  it('refuses more days than the month has', () => {
    expect(() =>
      calculatePay({
        workingDays: 20,
        periods: [
          {
            baseSalary: '2000',
            seniorityPercent: '0',
            hoursPerDay: 8,
            workedDays: 18,
            paidLeaveDays: 0,
          },
        ],
        items: [],
        deductions: [],
        bornBefore1960: false,
        absences: {
          paidLeave: none,
          sickEmployer: { percent: '70', parts: [] },
          sickNoiDays: 3,
          unpaidOwnDays: 0,
          unpaidEmployerDays: 0,
          minSelfInsured: '550.66',
        },
        params,
      }),
    ).toThrow('Отработените дни и отсъствията (21)');
  });
});
