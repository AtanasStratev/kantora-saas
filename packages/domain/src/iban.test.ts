import { describe, expect, it } from 'vitest';
import { formatIban, parseIban } from './iban';

// The examples are the published IBAN examples of the standard's registry style, not real
// accounts: GB82 WEST 1234 5698 7654 32 is the well-known ISO 13616 sample. The BG one is
// built below from a fictitious account with its check digits computed by the same rule.
const checkDigits = (country: string, bban: string) => {
  const s = bban + country + '00';
  let r = 0;
  for (const ch of s) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return String(98 - r).padStart(2, '0');
};

describe('parseIban', () => {
  it('accepts a valid IBAN in any spacing and case', () => {
    expect(parseIban('gb82 west 1234 5698 7654 32')).toEqual({
      ok: true,
      value: 'GB82WEST12345698765432',
    });
    const bban = 'TEST00000000000001';
    const bg = `BG${checkDigits('BG', bban)}${bban}`;
    expect(parseIban(bg)).toEqual({ ok: true, value: bg });
  });
  it('refuses a wrong check digit, a wrong shape and other characters', () => {
    expect(parseIban('GB83WEST12345698765432')).toMatchObject({ ok: false, error: /контролна/ });
    expect(parseIban('12WEST12345698765432')).toMatchObject({ ok: false });
    expect(parseIban('GB82WEST1234569876543!')).toMatchObject({ ok: false });
  });
  it('groups by four for screens', () => {
    expect(formatIban('GB82WEST12345698765432')).toBe('GB82 WEST 1234 5698 7654 32');
  });
});
