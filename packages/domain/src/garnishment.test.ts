/** ГПК, чл. 446, with the minimum wage of 2026 (620,20); worked out by hand in the comments. */
import { describe, expect, it } from 'vitest';
import { garnishmentLimit } from './garnishment';

const limit = (income: string, children = false) =>
  garnishmentLimit(income, '620.20', children).limit;

describe('garnishment limit', () => {
  it.each([
    // up to the minimum wage: nothing
    ['500.00', '0.00', '0.00'],
    ['620.20', '0.00', '0.00'],
    // 1/3 = 233.40 and 1/4 = 175.05, but 700.20 − 620.20 = 80 is all that can go
    ['700.20', '80.00', '80.00'],
    // 1/3 = 300 > 279.80 left above the wage; 1/4 = 225
    ['900.00', '279.80', '225.00'],
    // 1/3 = 400; 1/4 = 300
    ['1200.00', '400.00', '300.00'],
    // exactly two wages: 1240.40 / 3 = 413.466…; / 4 = 310.10
    ['1240.40', '413.47', '310.10'],
    // above two: 1/2 = 620.205 → 620.21, which leaves 620.20; 1/3 = 413.47
    ['1240.41', '620.21', '413.47'],
    // 1/2 = 1000; 1/3 = 666.666…
    ['2000.00', '1000.00', '666.67'],
    // exactly four wages 2480.80: 1/2 = 1240.40; 1/3 = 826.933…
    ['2480.80', '1240.40', '826.93'],
    // above four: over 2 × 620.20 = 1240.40; over 2.5 × 620.20 = 1550.50
    ['3000.00', '1759.60', '1449.50'],
  ])('%s: %s without children, %s with', (income, without, withChildren) => {
    expect(limit(income)).toBe(without);
    expect(limit(income, true)).toBe(withChildren);
  });

  it('the minimum wage is always left', () => {
    for (let c = 50_000; c < 400_000; c += 777) {
      for (const children of [false, true]) {
        const left = c - Number(limit((c / 100).toFixed(2), children).replace('.', ''));
        expect(left).toBeGreaterThanOrEqual(Math.min(c, 62_020));
      }
    }
  });
});
