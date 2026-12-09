import 'server-only';
import { parseFieldKeys, type FieldKeys } from '@kantora/db';
import { env } from './env';

let cached: FieldKeys | null = null;

/** The field encryption keys (ADR-0024), parsed once; a bad list stops the request. */
export function fieldKeys(): FieldKeys {
  cached ??= parseFieldKeys(
    env.FIELD_ENCRYPTION_KEYS,
    env.FIELD_ENCRYPTION_CURRENT,
    env.FIELD_INDEX_KEY,
  );
  return cached;
}
