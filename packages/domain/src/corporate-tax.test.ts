import { describe, expect, it } from 'vitest';
import { corporateTax, lossRemaining, lossUsableIn } from './corporate-tax';

// The terms and rates as in legal_parameter (migration 20261221100000): 5 years and
// 100 % until 2026, 10 years and 70 % from 2027; rate 10 %.
const carry = (y: number) => (y <= 2026 ? 5 : 10);

describe('loss terms (чл. 70, § 48)', () => {
  it('a 2021 loss: usable in 2026 and, under § 48, until 2031', () => {
    expect(lossUsableIn(2021, 2026, carry)).toBe(true);
    expect(lossUsableIn(2021, 2031, carry)).toBe(true);
    expect(lossUsableIn(2021, 2032, carry)).toBe(false);
  });
  it('a 2020 loss expired in 2025 is not revived in 2027', () => {
    expect(lossUsableIn(2020, 2025, carry)).toBe(true);
    expect(lossUsableIn(2020, 2026, carry)).toBe(false);
    expect(lossUsableIn(2020, 2027, carry)).toBe(false);
  });
  it('never in the year of the loss itself', () => {
    expect(lossUsableIn(2027, 2027, carry)).toBe(false);
  });
});

describe('corporate tax of a year', () => {
  it('2026: adjustments, the whole loss up to 100 %, tax 10 %', () => {
    const t = corporateTax({
      year: 2026,
      accountingResult: '10000.00',
      adjustments: [
        { direction: 'increase', amount: '1500.00' },
        { direction: 'decrease', amount: '1200.50' },
      ],
      losses: [
        { year: 2024, remaining: '3000.00' },
        { year: 2022, remaining: '2000.00' },
        { year: 2020, remaining: '999.00' },
      ],
      carryYears: carry,
      offsetPercent: '100',
      ratePercent: '10',
    });
    expect(t.beforeLoss).toBe('10299.50');
    expect(t.lossDeducted).toEqual([
      { year: 2022, amount: '2000.00' },
      { year: 2024, amount: '3000.00' },
    ]);
    expect(t.expired).toEqual([{ year: 2020, remaining: '999.00' }]);
    expect(t.taxResult).toBe('5299.50');
    expect(t.tax).toBe('529.95');
  });

  it('2027: at most 70 % of the result, the oldest loss first', () => {
    const t = corporateTax({
      year: 2027,
      accountingResult: '1000.01',
      adjustments: [],
      losses: [
        { year: 2026, remaining: '5000.00' },
        { year: 2023, remaining: '300.00' },
      ],
      carryYears: carry,
      offsetPercent: '70',
      ratePercent: '10',
    });
    // 70 % of 1000,01 = 700,007 → 700,01
    expect(t.lossCap).toBe('700.01');
    expect(t.lossDeducted).toEqual([
      { year: 2023, amount: '300.00' },
      { year: 2026, amount: '400.01' },
    ]);
    expect(t.taxResult).toBe('300.00');
    expect(t.tax).toBe('30.00');
  });

  it('a loss year: no tax, no deduction, the loss is carried', () => {
    const t = corporateTax({
      year: 2027,
      accountingResult: '-800.00',
      adjustments: [{ direction: 'increase', amount: '100.00' }],
      losses: [{ year: 2026, remaining: '50.00' }],
      carryYears: carry,
      offsetPercent: '70',
      ratePercent: '10',
    });
    expect([t.beforeLoss, t.lossDeductedTotal, t.taxResult, t.tax, t.newLoss]).toEqual([
      '-700.00',
      '0.00',
      '-700.00',
      '0.00',
      '700.00',
    ]);
    expect(t.lossDeducted).toEqual([]);
  });

  it('rounds the tax half up to the cent', () => {
    const t = corporateTax({
      year: 2026,
      accountingResult: '0.05',
      adjustments: [],
      losses: [],
      carryYears: carry,
      offsetPercent: '100',
      ratePercent: '10',
    });
    expect(t.tax).toBe('0.01');
  });
});

describe('what is left of a loss', () => {
  it('leva loss and leva deduction, used in a euro year: converted once', () => {
    // 1000 − 400 = 600 лв. → 306,775… → 306,78 €; then 6,78 € deducted in euro.
    expect(
      lossRemaining(
        [
          { currency: 'BGN', amount: '1000.00' },
          { currency: 'BGN', amount: '-400.00' },
          { currency: 'EUR', amount: '-6.78' },
        ],
        'EUR',
      ),
    ).toBe('300.00');
    expect(lossRemaining([{ currency: 'BGN', amount: '10.00' }], 'BGN')).toBe('10.00');
  });
});
