import { describe, expect, it } from 'vitest';
import { accountingPlan, monthlyAccrual, taxPlan } from './depreciation';

describe('accounting plan (СС 4, straight line)', () => {
  it('starts the month after the asset is put in use; the last month takes the rest', () => {
    const p = accountingPlan({
      cost: '1200.00',
      residualValue: '0',
      usefulLifeMonths: 36,
      putInUseDate: '2026-03-15',
      currency: 'EUR',
    });
    expect(p.months).toHaveLength(36);
    expect(p.months[0]).toMatchObject({
      year: 2026,
      month: 4,
      amount: '33.33',
      bookValue: '1166.67',
    });
    expect(p.months[35]).toMatchObject({
      year: 2029,
      month: 3,
      amount: '33.45',
      accumulated: '1200.00',
      bookValue: '0.00',
    });
    expect(p.conversion).toBeNull();
  });

  it('stops at the residual value; rounding up ends with a smaller last month', () => {
    const r = accountingPlan({
      cost: '1000.00',
      residualValue: '100.00',
      usefulLifeMonths: 12,
      putInUseDate: '2026-01-31',
      currency: 'EUR',
    });
    expect(r.months.map((m) => m.amount)).toEqual(Array(12).fill('75.00'));
    expect(r.months[11]?.bookValue).toBe('100.00');
    const up = accountingPlan({
      cost: '200.00',
      residualValue: '0',
      usefulLifeMonths: 3,
      putInUseDate: '2026-12-01',
      currency: 'EUR',
    });
    expect(up.months.map((m) => [m.year, m.month, m.amount])).toEqual([
      [2027, 1, '66.67'],
      [2027, 2, '66.67'],
      [2027, 3, '66.66'],
    ]);
  });

  it('an asset not yet in use has no plan', () => {
    expect(
      accountingPlan({
        cost: '100.00',
        residualValue: '0',
        usefulLifeMonths: 3,
        putInUseDate: null,
        currency: 'EUR',
      }).months,
    ).toEqual([]);
  });

  it('a 2025 asset in leva: converted value by value on 01.01.2026, then in euro', () => {
    const p = accountingPlan({
      cost: '2400.00',
      residualValue: '0',
      usefulLifeMonths: 24,
      putInUseDate: '2025-06-10',
      currency: 'BGN',
    });
    expect(p.months).toHaveLength(24);
    const lev = p.months.filter((m) => m.currency === 'BGN');
    expect(lev).toHaveLength(6);
    expect(lev[5]).toMatchObject({ year: 2025, month: 12, accumulated: '600.00' });
    // 2400 / 1,95583 = 1227,10; 600 / 1,95583 = 306,78; 920,32 over 18 months.
    expect(p.conversion).toEqual({ cost: '1227.10', residualValue: '0.00', accumulated: '306.78' });
    expect(p.months[6]).toMatchObject({ year: 2026, month: 1, currency: 'EUR', amount: '51.13' });
    expect(p.months[23]).toMatchObject({
      year: 2027,
      month: 6,
      amount: '51.11',
      accumulated: '1227.10',
      bookValue: '0.00',
    });
  });

  it('a lev asset fully depreciated before 2026 keeps its plan; its values are still converted', () => {
    const p = accountingPlan({
      cost: '300.00',
      residualValue: '0',
      usefulLifeMonths: 3,
      putInUseDate: '2025-01-15',
      currency: 'BGN',
    });
    expect(p.months).toHaveLength(3);
    expect(p.conversion).toEqual({ cost: '153.39', residualValue: '0.00', accumulated: '153.39' });
  });
});

describe('tax plan (ЗКПО чл. 58)', () => {
  it('ГДА = ДАС × ГДАН × M/12; never above the ДАС', () => {
    const same = taxPlan({
      cost: '1200.00',
      currency: 'EUR',
      putInUseDate: '2026-03-15',
      taxStart: 'same_month',
      ratePercent: '50',
    });
    expect(same.years.map((y) => [y.year, y.months, y.amount, y.taxValue])).toEqual([
      [2026, 10, '500.00', '700.00'],
      [2027, 12, '600.00', '100.00'],
      [2028, 12, '100.00', '0.00'],
    ]);
    const next = taxPlan({
      cost: '1200.00',
      currency: 'EUR',
      putInUseDate: '2026-03-15',
      taxStart: 'next_month',
      ratePercent: '50',
    });
    expect(next.years.map((y) => y.amount)).toEqual(['450.00', '600.00', '150.00']);
  });

  it('starting next month from December moves the start to January', () => {
    const p = taxPlan({
      cost: '1000.00',
      currency: 'EUR',
      putInUseDate: '2026-12-20',
      taxStart: 'next_month',
      ratePercent: '25',
    });
    expect(p.years[0]).toMatchObject({ year: 2027, months: 12, amount: '250.00' });
  });

  it('a 2025 asset in leva: ДАС and the accumulated amount converted on 01.01.2026', () => {
    const p = taxPlan({
      cost: '2000.00',
      currency: 'BGN',
      putInUseDate: '2025-06-01',
      taxStart: 'same_month',
      ratePercent: '25',
    });
    expect(p.years[0]).toMatchObject({ year: 2025, months: 7, currency: 'BGN', amount: '291.67' });
    expect(p.conversion).toEqual({ das: '1022.58', accumulated: '149.13' });
    expect(p.years.slice(1).map((y) => [y.year, y.currency, y.amount])).toEqual([
      [2026, 'EUR', '255.65'],
      [2027, 'EUR', '255.65'],
      [2028, 'EUR', '255.65'],
      [2029, 'EUR', '106.50'],
    ]);
    expect(p.years.at(-1)?.taxValue).toBe('0.00');
  });

  it('category VI: a fractional norm (100/7 years)', () => {
    const p = taxPlan({
      cost: '7000.00',
      currency: 'EUR',
      putInUseDate: '2026-01-10',
      taxStart: 'same_month',
      ratePercent: '14.2857',
    });
    expect(p.years[0]?.amount).toBe('1000.00');
    expect(p.years.at(-1)?.accumulated).toBe('7000.00');
  });
});

describe('monthly accrual (step 5)', () => {
  const eur = accountingPlan({
    cost: '1200.00',
    residualValue: '0',
    usefulLifeMonths: 36,
    putInUseDate: '2026-03-15',
    currency: 'EUR',
  });
  const base = {
    plan: eur,
    currency: 'EUR' as const,
    postedBgn: '0',
    postedEur: '0',
    lastPosted: null,
    booksFrom: { year: 2026, month: 1 },
  };

  it('charges the plan month; nothing before the plan starts or after it ends', () => {
    expect(monthlyAccrual({ ...base, period: { year: 2026, month: 3 } })).toBeNull();
    expect(monthlyAccrual({ ...base, period: { year: 2026, month: 4 } })).toEqual({
      amount: '33.33',
      months: 1,
    });
    expect(
      monthlyAccrual({
        ...base,
        period: { year: 2026, month: 5 },
        postedEur: '33.33',
        lastPosted: { year: 2026, month: 4 },
      }),
    ).toEqual({ amount: '33.33', months: 1 });
    const last = {
      ...base,
      postedEur: '1166.55',
      lastPosted: { year: 2029, month: 2 },
    };
    expect(monthlyAccrual({ ...last, period: { year: 2029, month: 3 } })).toEqual({
      amount: '33.45',
      months: 1,
    });
    expect(
      monthlyAccrual({
        ...last,
        postedEur: '1200.00',
        lastPosted: { year: 2029, month: 3 },
        period: { year: 2029, month: 4 },
      }),
    ).toBeNull();
  });

  it('catches up a missed month and says how many months it covers', () => {
    expect(
      monthlyAccrual({
        ...base,
        period: { year: 2026, month: 6 },
        postedEur: '33.33',
        lastPosted: { year: 2026, month: 4 },
      }),
    ).toEqual({ amount: '66.66', months: 2 });
  });

  // 1200 лв., 12 months from 09.2025: 100 лв. a month to 12.2025; on 01.01.2026 cost 613,55 €
  // and accumulated 400 лв. = 204,52 €; the 409,03 € left over 8 months = 51,13 € a month.
  const bgn = accountingPlan({
    cost: '1200.00',
    residualValue: '0',
    usefulLifeMonths: 12,
    putInUseDate: '2025-08-10',
    currency: 'BGN',
  });
  const lev = { ...base, plan: bgn, booksFrom: { year: 2025, month: 1 } };

  it('a lev asset: leva in 2025, the converted plan in euro from January 2026', () => {
    expect(
      monthlyAccrual({
        ...lev,
        currency: 'BGN',
        period: { year: 2025, month: 12 },
        postedBgn: '300.00',
        lastPosted: { year: 2025, month: 11 },
      }),
    ).toEqual({ amount: '100.00', months: 1 });
    expect(
      monthlyAccrual({
        ...lev,
        period: { year: 2026, month: 1 },
        postedBgn: '400.00',
        lastPosted: { year: 2025, month: 12 },
      }),
    ).toEqual({ amount: '51.13', months: 1 });
    // December 2025 missed: 204,52 + 51,13 − 300 лв. (153,39 €) = 102,26 €.
    expect(
      monthlyAccrual({
        ...lev,
        period: { year: 2026, month: 1 },
        postedBgn: '300.00',
        lastPosted: { year: 2025, month: 11 },
      }),
    ).toEqual({ amount: '102.26', months: 2 });
  });

  it('months before the company’s books are not charged', () => {
    expect(
      monthlyAccrual({
        ...lev,
        booksFrom: { year: 2026, month: 1 },
        period: { year: 2026, month: 1 },
      }),
    ).toEqual({ amount: '51.13', months: 1 });
  });
});
