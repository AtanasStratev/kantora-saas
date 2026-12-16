import { describe, expect, it } from 'vitest';
import {
  bookCurrencyOn,
  formatUsefulLife,
  reachesTaxThreshold,
  isTaxCategory,
  taxCategoryRoman,
  TAX_CATEGORY_LABEL,
} from './fixed-assets';

describe('fixed asset constants', () => {
  it('has the seven categories of ЗКПО чл. 55, ал. 1', () => {
    expect(Object.keys(TAX_CATEGORY_LABEL)).toHaveLength(7);
    expect(taxCategoryRoman(1)).toBe('I');
    expect(taxCategoryRoman(7)).toBe('VII');
    expect(isTaxCategory(4)).toBe(true);
    expect(isTaxCategory(0)).toBe(false);
    expect(isTaxCategory(8)).toBe(false);
    expect(isTaxCategory('4')).toBe(false);
  });

  it('formats a useful life in years and months', () => {
    expect(formatUsefulLife(60)).toBe('5 г.');
    expect(formatUsefulLife(63)).toBe('5 г. и 3 мес.');
    expect(formatUsefulLife(7)).toBe('7 мес.');
  });

  it('books are in leva up to 2025 and in euro from 2026', () => {
    expect(bookCurrencyOn('2025-12-31')).toBe('BGN');
    expect(bookCurrencyOn('2026-01-01')).toBe('EUR');
  });

  it('ЗКПО чл. 50: equal to the lower threshold passes; 700 лв. is 357,90 € for 2026 assets', () => {
    const lev = { value: '700', currency: 'BGN' as const };
    // 2025 asset in leva: compared in leva.
    expect(
      reachesTaxThreshold({ cost: '700.00', currency: 'BGN', legal: lev, policyEur: null }),
    ).toBe(true);
    expect(
      reachesTaxThreshold({ cost: '699.99', currency: 'BGN', legal: lev, policyEur: null }),
    ).toBe(false);
    // 2026 asset in euro: 700 / 1,95583 = 357,904… → 357,90.
    expect(
      reachesTaxThreshold({ cost: '357.90', currency: 'EUR', legal: lev, policyEur: null }),
    ).toBe(true);
    expect(
      reachesTaxThreshold({ cost: '357.89', currency: 'EUR', legal: lev, policyEur: null }),
    ).toBe(false);
    // 2027 asset: 1000 euro.
    const eur = { value: '1000', currency: 'EUR' as const };
    expect(
      reachesTaxThreshold({ cost: '999.99', currency: 'EUR', legal: eur, policyEur: null }),
    ).toBe(false);
    expect(
      reachesTaxThreshold({ cost: '1000.00', currency: 'EUR', legal: eur, policyEur: null }),
    ).toBe(true);
  });

  it('a lower policy threshold decides; a higher one does not', () => {
    const eur = { value: '1000', currency: 'EUR' as const };
    expect(
      reachesTaxThreshold({ cost: '600.00', currency: 'EUR', legal: eur, policyEur: '500.00' }),
    ).toBe(true);
    expect(
      reachesTaxThreshold({ cost: '400.00', currency: 'EUR', legal: eur, policyEur: '500.00' }),
    ).toBe(false);
    expect(
      reachesTaxThreshold({ cost: '1000.00', currency: 'EUR', legal: eur, policyEur: '2000.00' }),
    ).toBe(true);
    // A lev cost against a euro policy: 500 лв. = 255,65 €.
    const lev = { value: '700', currency: 'BGN' as const };
    expect(
      reachesTaxThreshold({ cost: '500.00', currency: 'BGN', legal: lev, policyEur: '255.65' }),
    ).toBe(true);
    expect(
      reachesTaxThreshold({ cost: '500.00', currency: 'BGN', legal: lev, policyEur: '255.66' }),
    ).toBe(false);
  });
});
