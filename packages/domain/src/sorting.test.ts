import { describe, expect, it } from 'vitest';
import { compareCodes, compareNames } from './sorting';

describe('Bulgarian order', () => {
  const texts = [
    '',
    '10',
    '9',
    '401',
    '401/2',
    '401/10',
    'Яна',
    'ябълка',
    'Ан',
    'ан',
    'Bolt',
    'щит',
    'ь',
  ];
  it('is the order of localeCompare', () => {
    for (const a of texts) {
      for (const b of texts) {
        expect(compareCodes(a, b)).toBe(a.localeCompare(b, 'bg', { numeric: true }));
        expect(compareNames(a, b)).toBe(a.localeCompare(b, 'bg'));
      }
    }
  });
  it('counts in codes', () => {
    expect(['401/10', '401/2', '99'].sort(compareCodes)).toEqual(['99', '401/2', '401/10']);
  });
});
