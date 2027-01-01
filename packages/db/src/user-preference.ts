import type { PoolClient } from 'pg';

/** Columns the signed-in user has hidden in a list (ADR-0080). Run inside `withUser`. */
export async function hiddenColumns(
  c: PoolClient,
  userId: string,
  list: string,
): Promise<string[]> {
  const r = await c.query<{ hidden: unknown }>(
    'SELECT hidden_columns -> $2 AS hidden FROM app.user_preference WHERE user_id = $1',
    [userId, list],
  );
  const hidden = r.rows[0]?.hidden;
  return Array.isArray(hidden) ? hidden.filter((k): k is string => typeof k === 'string') : [];
}

/** Remembers them. The theme and the other lists stay as they are. */
export async function setHiddenColumns(
  c: PoolClient,
  userId: string,
  list: string,
  hidden: readonly string[],
): Promise<void> {
  await c.query(
    `INSERT INTO app.user_preference (user_id, hidden_columns)
     VALUES ($1, jsonb_build_object($2::text, $3::jsonb))
     ON CONFLICT (user_id) DO UPDATE
       SET hidden_columns = app.user_preference.hidden_columns || EXCLUDED.hidden_columns, updated_at = now()
     WHERE app.user_preference.hidden_columns -> $2 IS DISTINCT FROM $3::jsonb`,
    [userId, list, JSON.stringify(hidden)],
  );
}
