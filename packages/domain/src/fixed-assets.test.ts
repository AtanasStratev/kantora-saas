import { describe, expect, it } from 'vitest';
import {
  formatUsefulLife,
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
});
