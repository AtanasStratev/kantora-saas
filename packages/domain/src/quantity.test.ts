import { describe, expect, it } from 'vitest';
import { formatQuantity, lineQuantity, parseQuantity } from './quantity';

describe('quantities by account (ADR-0066)', () => {
  it('reads what is typed and refuses zero, negative and over-precise ones', () => {
    expect(parseQuantity('')).toEqual({ ok: true, value: null });
    expect(parseQuantity('1 250,5')).toEqual({ ok: true, value: '1250.5' });
    expect(parseQuantity('0,0001')).toEqual({ ok: true, value: '0.0001' });
    for (const bad of ['0', '-3', '1,00001', 'abc', '1000000000000000']) {
      expect(parseQuantity(bad).ok).toBe(false);
    }
  });
  it('shows them grouped, without trailing zeros', () => {
    expect(formatQuantity('1250.5000').replace(/\s/g, ' ')).toBe('1 250,5');
    expect(formatQuantity('10.0000')).toBe('10');
    expect(formatQuantity('-3.2500')).toBe('-3,25');
  });
  it('writes a signed balance on either side without changing it', () => {
    expect(lineQuantity('5.0000', 'D')).toBe('5');
    expect(lineQuantity('-5.0000', 'C')).toBe('5');
    // Value on the credit, quantity still in: the line's quantity is negative.
    expect(lineQuantity('5.0000', 'C')).toBe('-5');
    expect(lineQuantity('0.0000', 'D')).toBeNull();
  });
});
