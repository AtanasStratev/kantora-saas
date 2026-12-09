import { randomBytes } from 'node:crypto';
import { describe, expect, it } from 'vitest';
import {
  blindIndex,
  decryptField,
  encryptField,
  fieldKeyVersion,
  FieldCryptoError,
  parseFieldKeys,
} from './field-crypto';

// Keys are random for each run; the IBAN is fictitious.
const k = () => randomBytes(32).toString('base64');
const [k1, k2, ix] = [k(), k(), k()];
const IBAN = 'BG00TEST00000000000000';

describe('field encryption (ADR-0024)', () => {
  const v1 = parseFieldKeys(`v1:${k1}`, 'v1', ix);

  it('round trip; a new nonce every time; the value is not in the stored text', () => {
    const a = encryptField(v1, IBAN, 'bank_account.iban:c1');
    const b = encryptField(v1, IBAN, 'bank_account.iban:c1');
    expect(a).not.toBe(b);
    expect(a.startsWith('v1.')).toBe(true);
    expect(a).not.toContain('TEST');
    expect(decryptField(v1, a, 'bank_account.iban:c1')).toBe(IBAN);
  });

  it('a value moved to another company or field does not decrypt; tampering is detected', () => {
    const a = encryptField(v1, IBAN, 'bank_account.iban:c1');
    expect(() => decryptField(v1, a, 'bank_account.iban:c2')).toThrow(FieldCryptoError);
    expect(() => decryptField(v1, a, 'employee.egn:c1')).toThrow(FieldCryptoError);
    const t = a.slice(0, -2) + (a.endsWith('A') ? 'BB' : 'AA');
    expect(() => decryptField(v1, t, 'bank_account.iban:c1')).toThrow(FieldCryptoError);
  });

  it('rotation: v2 becomes current, v1 values stay readable; an unknown version is refused', () => {
    const old = encryptField(v1, IBAN, 'x');
    const v2 = parseFieldKeys(`v1:${k1},v2:${k2}`, 'v2', ix);
    const fresh = encryptField(v2, IBAN, 'x');
    expect([fieldKeyVersion(old), fieldKeyVersion(fresh)]).toEqual(['v1', 'v2']);
    expect(decryptField(v2, old, 'x')).toBe(IBAN);
    expect(() => decryptField(v1, fresh, 'x')).toThrow(/Unknown field key version/);
  });

  it('the blind index finds equal values only in the same context and leaks neither', () => {
    const v2 = parseFieldKeys(`v1:${k1},v2:${k2}`, 'v2', ix);
    expect(blindIndex(v1, IBAN, 'c1')).toBe(blindIndex(v2, IBAN, 'c1')); // independent of rotation
    expect(blindIndex(v1, IBAN, 'c1')).not.toBe(blindIndex(v1, IBAN, 'c2'));
    expect(blindIndex(v1, IBAN, 'c1')).toMatch(/^[0-9a-f]{64}$/);
  });

  it('refuses bad key lists, and its messages never contain a key', () => {
    const bad = [
      () => parseFieldKeys('v1:short', 'v1', ix),
      () => parseFieldKeys(`v1:${k1}`, 'v2', ix),
      () => parseFieldKeys(`v1:${k1},v1:${k2}`, 'v1', ix),
      () => parseFieldKeys(`v1:${k1}`, 'v1', k1),
    ];
    for (const f of bad) {
      try {
        f();
        throw new Error('not refused');
      } catch (e) {
        expect(e).toBeInstanceOf(FieldCryptoError);
        expect(String((e as Error).message)).not.toContain(k1);
      }
    }
  });
});
