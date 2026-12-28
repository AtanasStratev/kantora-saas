import { describe, expect, it } from 'vitest';
import { totp } from '../../../../scripts/dev-totp.mjs';
import { base32, newBackupCodes, totpCode, totpUri, verifyTotp } from './totp';

// RFC 6238, appendix B (SHA-1), the last six of its eight digits.
const RFC = '12345678901234567890';

describe('authenticator codes', () => {
  it.each([
    [59, '287082'],
    [1111111109, '081804'],
    [1234567890, '005924'],
    [20000000000, '353130'],
  ])('RFC 6238 at %d s', (at, code) => {
    expect(totpCode(RFC, Math.floor(at / 30))).toBe(code);
    expect(verifyTotp(RFC, code, at * 1000)).toBe(true);
  });
  it('accepts one step to each side and no more', () => {
    const at = 1_234_567_890_000;
    const code = totpCode(RFC, Math.floor(at / 30_000));
    expect(verifyTotp(RFC, code, at + 30_000)).toBe(true);
    expect(verifyTotp(RFC, code, at - 30_000)).toBe(true);
    expect(verifyTotp(RFC, code, at + 90_000)).toBe(false);
    expect(verifyTotp(RFC, '', at)).toBe(false);
    expect(verifyTotp(RFC, '12345678', at)).toBe(false);
  });
  it('an application that reads the address gives the same code', () => {
    const uri = new URL(totpUri(RFC, 'Кантора', 'a@example.test'));
    const now = 1_700_000_000_000;
    expect(uri.searchParams.get('secret')).toBe('GEZDGNBVGY3TQOJQGEZDGNBVGY3TQOJQ');
    expect(totp(uri.searchParams.get('secret') ?? '', now)).toBe(
      totpCode(RFC, Math.floor(now / 30_000)),
    );
    expect(base32('f')).toBe('MY');
  });
  it('ten different backup codes', () => {
    const codes = newBackupCodes();
    expect(new Set(codes).size).toBe(10);
    expect(codes.every((c) => /^[A-Za-z0-9]{5}-[A-Za-z0-9]{5}$/.test(c))).toBe(true);
  });
});
