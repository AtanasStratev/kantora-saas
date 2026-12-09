import { createCipheriv, createDecipheriv, createHmac, randomBytes } from 'node:crypto';

/**
 * Field-level encryption (CLAUDE.md rule 7, ADR-0024): IBAN now; ЕГН and wages later.
 *
 * - AES-256-GCM in the application: the keys never reach PostgreSQL, a database dump holds
 *   only ciphertext.
 * - Stored form: `<keyVersion>.<base64url(iv ‖ tag ‖ ciphertext)>`. The version names the
 *   key, so old values stay readable after a new key becomes current (rotation).
 * - The context (field and company) is authenticated data: a value copied to another row
 *   or another company does not decrypt.
 * - `blindIndex` is an HMAC with a separate key, for exact lookup (e.g. an IBAN from a bank
 *   statement) without decrypting every row.
 * Values and keys never appear in error messages or logs.
 */
export type FieldKeys = {
  current: string;
  keys: ReadonlyMap<string, Buffer>;
  indexKey: Buffer;
};

export class FieldCryptoError extends Error {}

const VERSION = /^v[0-9]{1,4}$/;

/** "v1:<base64 32 bytes>,v2:<…>", the current version, and the index key (base64 32 bytes). */
export function parseFieldKeys(spec: string, current: string, indexKey: string): FieldKeys {
  const keys = new Map<string, Buffer>();
  for (const part of spec
    .split(',')
    .map((p) => p.trim())
    .filter(Boolean)) {
    const i = part.indexOf(':');
    const version = part.slice(0, i);
    const key = Buffer.from(part.slice(i + 1), 'base64');
    if (i < 1 || !VERSION.test(version) || key.length !== 32 || keys.has(version)) {
      throw new FieldCryptoError('Invalid field encryption key list.');
    }
    keys.set(version, key);
  }
  if (!keys.has(current)) throw new FieldCryptoError('The current field key is not in the list.');
  const index = Buffer.from(indexKey, 'base64');
  if (index.length !== 32) throw new FieldCryptoError('Invalid field index key.');
  if ([...keys.values()].some((k) => k.equals(index))) {
    throw new FieldCryptoError('The index key must differ from the encryption keys.');
  }
  return { current, keys, indexKey: index };
}

export function encryptField(keys: FieldKeys, plaintext: string, context: string): string {
  const key = keys.keys.get(keys.current);
  if (!key) throw new FieldCryptoError('No current field key.');
  const iv = randomBytes(12);
  const c = createCipheriv('aes-256-gcm', key, iv);
  c.setAAD(Buffer.from(context, 'utf8'));
  const ct = Buffer.concat([c.update(plaintext, 'utf8'), c.final()]);
  return `${keys.current}.${Buffer.concat([iv, c.getAuthTag(), ct]).toString('base64url')}`;
}

export function decryptField(keys: FieldKeys, stored: string, context: string): string {
  const dot = stored.indexOf('.');
  const key = keys.keys.get(stored.slice(0, dot));
  if (dot < 1 || !key) throw new FieldCryptoError('Unknown field key version.');
  const raw = Buffer.from(stored.slice(dot + 1), 'base64url');
  if (raw.length < 28) throw new FieldCryptoError('Damaged encrypted field.');
  try {
    const d = createDecipheriv('aes-256-gcm', key, raw.subarray(0, 12));
    d.setAAD(Buffer.from(context, 'utf8'));
    d.setAuthTag(raw.subarray(12, 28));
    return Buffer.concat([d.update(raw.subarray(28)), d.final()]).toString('utf8');
  } catch {
    throw new FieldCryptoError('The encrypted field could not be read.');
  }
}

/** The key version a stored value was written with (for rotation). */
export const fieldKeyVersion = (stored: string) => stored.slice(0, stored.indexOf('.'));

/** Deterministic lookup value; `context` separates fields and companies. */
export function blindIndex(keys: FieldKeys, value: string, context: string): string {
  return createHmac('sha256', keys.indexKey).update(`${context}\u0000${value}`).digest('hex');
}
