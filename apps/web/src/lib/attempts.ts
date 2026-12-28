import 'server-only';
import { createHash } from 'node:crypto';
import type { Pool } from 'pg';

/**
 * Attempts counted in the database, so for every process together (ADR-0071). Counted before the
 * check, so that parallel tries are counted too. The key keeps only a hash: no e-mail in it.
 */
const hashed = (parts: readonly string[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('base64url');

export async function takeAttempt(
  pool: Pool,
  parts: readonly string[],
  windowSeconds: number,
): Promise<number> {
  const r = await pool.query<{ count: number }>(
    `INSERT INTO auth.attempt AS a (key, count, window_end)
     VALUES ($1, 1, now() + make_interval(secs => $2))
     ON CONFLICT (key) DO UPDATE SET
       count = CASE WHEN a.window_end <= now() THEN 1 ELSE a.count + 1 END,
       window_end = CASE WHEN a.window_end <= now() THEN excluded.window_end ELSE a.window_end END
     RETURNING count`,
    [hashed(parts), windowSeconds],
  );
  return r.rows[0]?.count ?? Number.MAX_SAFE_INTEGER;
}

/** After a success: the count starts again, and what has expired is swept out. */
export async function clearAttempts(pool: Pool, parts: readonly string[]): Promise<void> {
  await pool.query('DELETE FROM auth.attempt WHERE key = $1 OR window_end < now()', [
    hashed(parts),
  ]);
}
