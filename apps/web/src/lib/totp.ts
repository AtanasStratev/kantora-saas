import { createHmac, randomInt, timingSafeEqual } from 'node:crypto';

/** Codes of an authenticator application (RFC 6238: SHA-1, 6 digits, 30 s), as Better Auth has them. */
const STEP = 30;
const BASE32 = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789';

export function totpCode(secret: string, counter: number): string {
  const message = Buffer.alloc(8);
  message.writeBigUInt64BE(BigInt(counter));
  const mac = createHmac('sha1', secret).update(message).digest();
  const offset = (mac.at(-1) ?? 0) & 0xf;
  return String((mac.readUInt32BE(offset) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The code of now, or of the step before or after it: the clock of a phone is never exact. */
export function verifyTotp(secret: string, code: string, now = Date.now()): boolean {
  if (!/^\d{6}$/.test(code)) return false;
  const counter = Math.floor(now / 1000 / STEP);
  return [counter - 1, counter, counter + 1].some((c) =>
    timingSafeEqual(Buffer.from(totpCode(secret, c)), Buffer.from(code)),
  );
}

export function base32(text: string): string {
  let bits = '';
  for (const byte of Buffer.from(text)) bits += byte.toString(2).padStart(8, '0');
  return (bits.match(/.{1,5}/g) ?? [])
    .map((b) => BASE32[parseInt(b.padEnd(5, '0'), 2)] ?? '')
    .join('');
}

export function totpUri(secret: string, issuer: string, account: string): string {
  const q = new URLSearchParams({ secret: base32(secret), issuer, digits: '6', period: '30' });
  return `otpauth://totp/${encodeURIComponent(issuer)}:${encodeURIComponent(account)}?${q.toString()}`;
}

export const randomText = (length: number): string =>
  Array.from({ length }, () => LETTERS[randomInt(LETTERS.length)] ?? '').join('');

/** Ten codes "xxxxx-xxxxx", the shape Better Auth gives and checks. */
export const newBackupCodes = (): string[] =>
  Array.from({ length: 10 }, () => `${randomText(5)}-${randomText(5)}`);
