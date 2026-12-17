import { describe, expect, it } from 'vitest';
import {
  accountingPlan,
  disposalTaxEffect,
  fullyDepreciated,
  monthlyAccrual,
  planInYear,
  postedAccumulated,
  taxPlan,
} from './depreciation';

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
      [2028, 2, '100.00', '0.00'],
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

describe('changes of the asset (step 6)', () => {
  // 1200 € from 04.2026 over 36 months: 33,33 € a month.
  const base = {
    cost: '1200.00',
    residualValue: '0',
    usefulLifeMonths: 36,
    putInUseDate: '2026-03-15',
    currency: 'EUR' as const,
  };
  const at = (p: ReturnType<typeof accountingPlan>, y: number, m: number) =>
    p.months.find((x) => x.year === y && x.month === m);

  it('an improvement adds to the cost from the next month; the rest over the months left', () => {
    // After 6 months (199,98 €): 1500 − 199,98 = 1300,02 € over 30 months = 43,33 €.
    const p = accountingPlan({
      ...base,
      changes: [{ kind: 'improvement', date: '2026-09-20', amount: '300.00' }],
    });
    expect(at(p, 2026, 9)?.amount).toBe('33.33');
    expect(at(p, 2026, 10)).toMatchObject({ amount: '43.33', bookValue: '1256.69' });
    expect(p.months).toHaveLength(36);
    expect(p.months[35]).toMatchObject({
      year: 2029,
      month: 3,
      amount: '43.45',
      accumulated: '1500.00',
    });
  });

  it('a new useful life spreads what is left over the months left (prospective)', () => {
    // 24 months in all: 1000,02 € over the 18 left = 55,56 €; the last 55,50 €.
    const p = accountingPlan({
      ...base,
      changes: [{ kind: 'revision', date: '2026-09-30', usefulLifeMonths: 24 }],
    });
    expect(at(p, 2026, 10)?.amount).toBe('55.56');
    expect(p.months).toHaveLength(24);
    expect(p.months[23]).toMatchObject({ year: 2028, month: 3, amount: '55.50' });
  });

  it('out of use: no depreciation from the month after, back from the month after the return', () => {
    const p = accountingPlan({
      ...base,
      changes: [
        { kind: 'suspend', date: '2026-06-10' },
        { kind: 'resume', date: '2026-09-05' },
      ],
    });
    expect(at(p, 2026, 6)?.amount).toBe('33.33');
    expect(at(p, 2026, 7)).toBeUndefined();
    expect(at(p, 2026, 9)).toBeUndefined();
    expect(at(p, 2026, 10)?.amount).toBe('33.33');
    expect(p.months).toHaveLength(36);
    expect(p.months[35]).toMatchObject({ year: 2029, month: 6, accumulated: '1200.00' });
    const open = accountingPlan({ ...base, changes: [{ kind: 'suspend', date: '2026-06-10' }] });
    expect(open.months).toHaveLength(3);
  });

  const tax = {
    cost: '1200.00',
    currency: 'EUR' as const,
    putInUseDate: '2026-03-15',
    taxStart: 'next_month' as const,
    ratePercent: '50',
  };
  const years = (p: ReturnType<typeof taxPlan>) =>
    p.years.map((y) => [y.year, y.months, y.amount, y.reversal, y.accumulated]);

  it('tax: an improvement adds to the ДАС from the month it is completed (чл. 63)', () => {
    // Apr–Aug 5 × 50 € + Sep–Dec 4 × 62,50 € = 500 €.
    const p = taxPlan({
      ...tax,
      changes: [{ kind: 'improvement', date: '2026-09-20', amount: '300.00' }],
    });
    expect(years(p)).toEqual([
      [2026, 9, '500.00', null, '500.00'],
      [2027, 12, '750.00', null, '1250.00'],
      [2028, 4, '250.00', null, '1500.00'],
    ]);
  });

  it('tax: out of use 12 months or less changes nothing (чл. 59)', () => {
    const p = taxPlan({
      ...tax,
      changes: [
        { kind: 'suspend', date: '2026-05-10' },
        { kind: 'resume', date: '2027-03-01' },
      ],
    });
    expect(years(p)).toEqual([
      [2026, 9, '450.00', null, '450.00'],
      [2027, 12, '600.00', null, '1050.00'],
      [2028, 3, '150.00', null, '1200.00'],
    ]);
  });

  it('tax: out of use more than 12 months takes the 12 months back and stops (чл. 59)', () => {
    // Out of use from 06.2026, back in 08.2027: the 12 months 06.2026–05.2027 (600 €) are
    // taken back in 2027; June and July 2027 are not depreciated.
    const p = taxPlan({
      ...tax,
      changes: [
        { kind: 'suspend', date: '2026-05-10' },
        { kind: 'resume', date: '2027-08-03' },
      ],
    });
    expect(years(p)).toEqual([
      [2026, 9, '450.00', null, '450.00'],
      [2027, 10, '-100.00', '-600.00', '350.00'],
      [2028, 12, '600.00', null, '950.00'],
      [2029, 5, '250.00', null, '1200.00'],
    ]);
    const open = taxPlan({ ...tax, changes: [{ kind: 'suspend', date: '2026-05-10' }] });
    expect(years(open)).toEqual([
      [2026, 9, '450.00', null, '450.00'],
      [2027, 5, '-350.00', '-600.00', '100.00'],
    ]);
  });

  it('tax: a norm set for a year applies from that year on (чл. 55)', () => {
    const p = taxPlan({
      ...tax,
      changes: [{ kind: 'taxRate', date: '2027-01-01', ratePercent: '30' }],
    });
    expect(p.years.map((y) => [y.year, y.ratePercent, y.amount])).toEqual([
      [2026, '50', '450.00'],
      [2027, '30', '360.00'],
      [2028, '30', '360.00'],
      [2029, '30', '30.00'],
    ]);
  });
});

describe('disposal (step 7)', () => {
  const eur = {
    cost: '1200.00',
    residualValue: '0',
    usefulLifeMonths: 36,
    putInUseDate: '2026-03-15',
    currency: 'EUR' as const,
  };

  it('depreciates up to the month of the disposal (СС 4, т. 6.2)', () => {
    const p = accountingPlan({ ...eur, disposalDate: '2026-09-10' });
    expect(p.months.map((m) => [m.month, m.amount])).toEqual([
      [4, '33.33'],
      [5, '33.33'],
      [6, '33.33'],
      [7, '33.33'],
      [8, '33.33'],
      [9, '33.33'],
    ]);
    expect(p.end).toEqual({
      currency: 'EUR',
      cost: '1200.00',
      residualValue: '0.00',
      accumulated: '199.98',
      bookValue: '1000.02',
    });
    expect(fullyDepreciated(p.end)).toBe(false);
    const same = accountingPlan({ ...eur, disposalDate: '2026-03-20' });
    expect(same.months).toEqual([]);
    expect(same.end.bookValue).toBe('1200.00');
  });

  it('writes off a cost completed in the month of the disposal with the asset', () => {
    const p = accountingPlan({
      ...eur,
      changes: [{ kind: 'improvement', date: '2026-09-05', amount: '300.00' }],
      disposalDate: '2026-09-10',
    });
    expect(p.months).toHaveLength(6);
    expect(p.end).toMatchObject({ cost: '1500.00', accumulated: '199.98', bookValue: '1300.02' });
  });

  it('a lev asset: in leva when written off in 2025, converted when in 2026', () => {
    const lev = { ...eur, cost: '1000.00', putInUseDate: '2025-01-15', currency: 'BGN' as const };
    const in2025 = accountingPlan({ ...lev, usefulLifeMonths: 10, disposalDate: '2025-04-30' });
    expect(in2025.conversion).toBeNull();
    expect(in2025.end).toMatchObject({
      currency: 'BGN',
      accumulated: '300.00',
      bookValue: '700.00',
    });
    // 11 months × 50,00 лв.; on 01.01.2026: 511,29 and 281,21 €; then (511,29 − 281,21) / 9.
    const in2026 = accountingPlan({ ...lev, usefulLifeMonths: 20, disposalDate: '2026-02-15' });
    expect(in2026.months.slice(-2).map((m) => [m.year, m.month, m.amount])).toEqual([
      [2026, 1, '25.56'],
      [2026, 2, '25.56'],
    ]);
    expect(in2026.end).toEqual({
      currency: 'EUR',
      cost: '511.29',
      residualValue: '0.00',
      accumulated: '332.33',
      bookValue: '178.96',
    });
  });

  const tax = {
    cost: '1200.00',
    currency: 'EUR' as const,
    putInUseDate: '2026-03-15',
    taxStart: 'same_month' as const,
    ratePercent: '50',
  };

  it('leaves the tax plan at the start of the month of the disposal (ЗКПО чл. 60, ал. 2)', () => {
    const p = taxPlan({ ...tax, disposal: { date: '2027-05-10', fullyDepreciated: false } });
    expect(p.years.map((y) => [y.year, y.months, y.amount])).toEqual([
      [2026, 10, '500.00'],
      [2027, 4, '200.00'],
    ]);
    expect(p.writeOff).toEqual({ year: 2027, month: 5, currency: 'EUR', taxValue: '500.00' });
  });

  it('stays in the tax plan when fully depreciated for accounting (чл. 60, ал. 3, т. 1)', () => {
    const p = taxPlan({ ...tax, disposal: { date: '2027-05-10', fullyDepreciated: true } });
    expect(p.years.map((y) => y.amount)).toEqual(['500.00', '600.00', '100.00']);
    expect(p.writeOff).toEqual({ year: 2028, month: null, currency: 'EUR', taxValue: '0.00' });
    const short = accountingPlan({ ...eur, usefulLifeMonths: 12, disposalDate: '2027-06-01' });
    expect(fullyDepreciated(short.end)).toBe(true);
  });

  it('a suspension ended by the disposal is not a suspension of more than 12 months', () => {
    const p = taxPlan({
      ...tax,
      changes: [{ kind: 'suspend', date: '2026-06-10' }],
      disposal: { date: '2026-12-05', fullyDepreciated: false },
    });
    expect(p.years.map((y) => [y.year, y.months, y.amount, y.reversal])).toEqual([
      [2026, 9, '450.00', null],
    ]);
    expect(p.writeOff?.taxValue).toBe('750.00');
    const never = taxPlan({
      ...tax,
      putInUseDate: null,
      disposal: { date: '2026-05-10', fullyDepreciated: false },
    });
    expect(never.writeOff).toEqual({ year: 2026, month: 5, currency: 'EUR', taxValue: '1200.00' });
  });

  it('ЗКПО чл. 66: book value up, tax value down; not for a shortage above the book value', () => {
    expect(disposalTaxEffect({ kind: 'sale', bookValue: '100.00', taxValue: '300.00' })).toEqual({
      increase: '100.00',
      decrease: '300.00',
      shortageException: false,
    });
    expect(
      disposalTaxEffect({ kind: 'shortage', bookValue: '100.00', taxValue: '300.00' }),
    ).toEqual({ increase: '0.00', decrease: '0.00', shortageException: true });
    expect(
      disposalTaxEffect({ kind: 'shortage', bookValue: '300.00', taxValue: '100.00' }),
    ).toMatchObject({ increase: '300.00', decrease: '100.00' });
  });
});

describe('opening values of an asset taken over (step 8)', () => {
  const lev = {
    cost: '12000.00',
    residualValue: '0',
    usefulLifeMonths: 60,
    putInUseDate: '2023-01-10',
    currency: 'BGN' as const,
  };

  it('goes on from the opening: the rest over the months left, converted on 01.01.2026', () => {
    // 35 months used (02.2023–12.2025), 6000 лв. charged by the old program (not 7000).
    const p = accountingPlan({
      ...lev,
      opening: { date: '2025-12-31', accumulated: '6000.00', taxAccumulated: null },
    });
    expect(p.conversion).toEqual({
      cost: '6135.50',
      residualValue: '0.00',
      accumulated: '3067.75',
    });
    // (6135,50 − 3067,75) / 25 = 122,71.
    expect(p.months).toHaveLength(25);
    expect(p.months[0]).toMatchObject({ year: 2026, month: 1, amount: '122.71' });
    expect(p.months.at(-1)).toMatchObject({ year: 2028, month: 1, bookValue: '0.00' });
  });

  it('the tax plan goes on from the accumulated tax depreciation', () => {
    const p = taxPlan({
      cost: '12000.00',
      currency: 'BGN',
      putInUseDate: '2023-01-10',
      taxStart: 'same_month',
      ratePercent: '10',
      opening: { date: '2025-12-31', accumulated: '6000.00', taxAccumulated: '3500.00' },
    });
    expect(p.conversion).toEqual({ das: '6135.50', accumulated: '1789.52' });
    expect(p.years[0]).toMatchObject({ year: 2026, months: 12, amount: '613.55' });
  });

  it('an opening in the middle of 2026: the months before it are not charged again', () => {
    const eur = {
      cost: '1200.00',
      residualValue: '0',
      usefulLifeMonths: 36,
      putInUseDate: '2026-03-15',
      currency: 'EUR' as const,
    };
    const opening = { date: '2026-06-30', accumulated: '150.00', taxAccumulated: '150.00' };
    const p = accountingPlan({ ...eur, opening });
    // 3 months used, (1200 − 150) / 33 = 31,82.
    expect(p.months[0]).toMatchObject({ year: 2026, month: 7, amount: '31.82' });
    expect(
      monthlyAccrual({
        plan: p,
        period: { year: 2026, month: 7 },
        currency: 'EUR',
        postedBgn: '0',
        postedEur: '0',
        lastPosted: null,
        booksFrom: { year: 2026, month: 1 },
      }),
    ).toEqual({ amount: '31.82', months: 1 });
    const t = taxPlan({
      cost: '1200.00',
      currency: 'EUR',
      putInUseDate: '2026-03-15',
      taxStart: 'next_month',
      ratePercent: '50',
      opening,
    });
    expect(t.years.map((y) => [y.year, y.months, y.amount, y.accumulated])).toEqual([
      [2026, 6, '300.00', '450.00'],
      [2027, 12, '600.00', '1050.00'],
      [2028, 3, '150.00', '1200.00'],
    ]);
  });
});

describe('register values (step 9)', () => {
  it('posted accumulated: opening plus accruals; lev totals converted once', () => {
    expect(
      postedAccumulated({
        currency: 'BGN',
        opening: { accumulated: '6000.00', currency: 'BGN' },
        postedBgn: '400.00',
        postedEur: '0',
      }),
    ).toBe('6400.00');
    // 6000 лв. + 0 → 3067,75 €; + 122,71 € accrued in 2026.
    expect(
      postedAccumulated({
        currency: 'EUR',
        opening: { accumulated: '6000.00', currency: 'BGN' },
        postedBgn: '0',
        postedEur: '122.71',
      }),
    ).toBe('3190.46');
    const p = accountingPlan({
      cost: '1200.00',
      residualValue: '0',
      usefulLifeMonths: 36,
      putInUseDate: '2026-03-15',
      currency: 'EUR',
    });
    expect([planInYear(p, 2026), planInYear(p, 2029), planInYear(p, 2030)]).toEqual([
      '299.97',
      '100.11',
      '0.00',
    ]);
  });
});
