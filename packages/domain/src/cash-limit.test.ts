import { describe, expect, it } from 'vitest';
import { cashLimitIn, reachesCashLimit } from './cash-limit';

// 10 000 лв. and 1000 лв. are the values of чл. 3, ал. 1, т. 1 and т. 4 (legal_parameter).
describe('cash payment limit', () => {
  it('in leva until 2025; in euro from 2026 by ЗВЕРБ чл. 11–13', () => {
    expect(cashLimitIn('10000', 'BGN')).toBe('10000.00');
    expect(cashLimitIn('10000', 'EUR')).toBe('5112.92'); // 10000 / 1.95583 = 5112.9188…
    expect(cashLimitIn('1000', 'EUR')).toBe('511.29');
  });
  it('"равна на или надвишаваща": the limit itself is reached', () => {
    expect(reachesCashLimit('5112.92', '5112.92')).toBe(true);
    expect(reachesCashLimit('5112.91', '5112.92')).toBe(false);
    expect(reachesCashLimit('-6000.00', '5112.92')).toBe(true);
  });
});
