import type { PoolClient } from 'pg';

export type SignInEventRow = {
  id: string;
  at: Date;
  user_id: string;
  full_name: string;
  kind: string;
  method: string | null;
  ip: string | null;
  device: string | null;
};
export const SIGN_IN_PAGE_SIZE = 50;

/**
 * Sign-in events (ADR-0071). The database decides whose may be seen: one's own, and for the owner
 * of the office in the context those of its members.
 */
export async function signInEvents(
  c: PoolClient,
  f: { userId?: string; before?: string; limit?: number } = {},
): Promise<{ rows: SignInEventRow[]; next: string | null }> {
  const limit = f.limit ?? SIGN_IN_PAGE_SIZE;
  const { rows } = await c.query<SignInEventRow>(
    'SELECT id::text, at, user_id, full_name, kind, method, ip, device FROM app.sign_in_events($1, $2, $3)',
    [f.userId ?? null, f.before ?? null, limit + 1],
  );
  const page = rows.slice(0, limit);
  return { rows: page, next: rows.length > limit ? (page.at(-1)?.id ?? null) : null };
}
