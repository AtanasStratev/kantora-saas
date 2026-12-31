import { keyVersions, parseFieldKeys, rekey } from '@kantora/db';
import pg from 'pg';
import { errorCode } from './audit-check';

/** After a new key (deploy/new-key.sh): writes the encrypted fields anew. Prints counts only. */
const need = (name: string): string => {
  const v = process.env[name];
  if (!v) throw new Error(`${name} is not set.`);
  return v;
};
const pool = new pg.Pool({ connectionString: need('DATABASE_URL'), max: 2 });
try {
  const keys = parseFieldKeys(
    need('FIELD_ENCRYPTION_KEYS'),
    need('FIELD_ENCRYPTION_CURRENT'),
    need('FIELD_INDEX_KEY'),
  );
  const previous = process.env.FIELD_INDEX_KEY_PREVIOUS;
  const done = await rekey(
    pool,
    keys,
    previous ? { previousIndexKey: Buffer.from(previous, 'base64') } : {},
  );
  for (const [table, rows] of Object.entries(done.tables)) console.log(`${table}: ${rows}`);
  if (done.unknownDuplicates) {
    console.log(`Bank rows whose second import would not be noticed: ${done.unknownDuplicates}`);
  }
  for (const v of await keyVersions(pool)) console.log(`  ${v.place} ${v.version}: ${v.count}`);
  console.log(`Everything is written with ${keys.current}.`);
} catch (e) {
  // The code only: a message of the database may quote a row.
  console.error(`The fields were NOT all written anew: ${errorCode(e)}`);
  process.exitCode = 1;
} finally {
  await pool.end();
}
