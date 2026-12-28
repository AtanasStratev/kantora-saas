import { DatabaseError, type Pool, type PoolClient } from 'pg';
import { z } from 'zod';

/**
 * Set by the server process (request-guard.ts): where the address of the visitor comes from, and
 * who hears about a refusal of the database. On globalThis, because the framework bundles this
 * file more than once.
 */
const g = globalThis as typeof globalThis & {
  __kantoraClientIp?: () => string | null;
  __kantoraDenied?: (table: string | null) => void;
};
export const setClientIpSource = (source: () => string | null): void => {
  g.__kantoraClientIp = source;
};
export const reportDenied = (report: (table: string | null) => void): void => {
  g.__kantoraDenied = report;
};
function denied(err: unknown): void {
  if (err instanceof DatabaseError && err.code === '42501') g.__kantoraDenied?.(err.table ?? null);
}

/**
 * The tenant context of one request or job (ADR-0002).
 * `companyId` is optional: office-level screens (company list, users) have no company.
 */
export const TenantContext = z.object({
  userId: z.uuid(),
  officeId: z.uuid(),
  companyId: z.uuid().optional(),
  ip: z.union([z.ipv4(), z.ipv6()]).optional(),
});
export type TenantContext = z.infer<typeof TenantContext>;

/**
 * Runs `fn` in a transaction where only the signed-in user is known (no office yet):
 * registration and office selection right after sign-in. RLS still applies, so office
 * and company data stay invisible; only app.register_office / app.my_offices are useful.
 */
export async function withUser<T>(
  pool: Pool,
  userId: string,
  fn: (client: PoolClient) => Promise<T>,
): Promise<T> {
  const id = z.uuid().parse(userId);
  const client = await pool.connect();
  try {
    await client.query('BEGIN');
    await client.query(
      `SELECT set_config('app.user_id', $1, true), set_config('app.ip', $2, true)`,
      [id, g.__kantoraClientIp?.() ?? ''],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    denied(err);
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * Runs `fn` inside a transaction with the tenant context set via set_config(..., true)
 * (equivalent to SET LOCAL: the values vanish at COMMIT/ROLLBACK, so pooled connections
 * never leak context). This is the ONLY way application code may touch tenant data.
 */
export async function withTenant<T>(
  pool: Pool,
  ctx: TenantContext,
  fn: (client: PoolClient) => Promise<T>,
  opts: { snapshot?: boolean } = {},
): Promise<T> {
  const c = TenantContext.parse(ctx);
  const client = await pool.connect();
  try {
    // `snapshot`: one read-only view of the data for the whole transaction, for files that
    // are read with many queries and must agree with themselves (SAF-T, ADR-0057).
    await client.query(opts.snapshot ? 'BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY' : 'BEGIN');
    await client.query(
      `SELECT set_config('app.user_id', $1, true),
              set_config('app.office_id', $2, true),
              set_config('app.company_id', $3, true),
              set_config('app.ip', $4, true)`,
      [c.userId, c.officeId, c.companyId ?? '', c.ip ?? g.__kantoraClientIp?.() ?? ''],
    );
    const result = await fn(client);
    await client.query('COMMIT');
    return result;
  } catch (err) {
    denied(err);
    await client.query('ROLLBACK').catch(() => undefined);
    throw err;
  } finally {
    client.release();
  }
}

/**
 * A pool whose only connection is `client`, already inside a `snapshot` transaction: queries
 * that open their own `withTenant` then all read the same moment (the full export, ADR-0068).
 * The inner BEGIN and COMMIT do nothing; the context of the inner call stays set, so every
 * read has to go through `withTenant`. One call at a time.
 */
export function snapshotPool(client: PoolClient): Pool {
  const query = (text: unknown, ...rest: unknown[]) =>
    typeof text === 'string' && /^(BEGIN|COMMIT|ROLLBACK)/.test(text)
      ? Promise.resolve()
      : (client.query as (...a: unknown[]) => unknown).call(client, text, ...rest);
  return {
    connect: () => Promise.resolve({ query, release: () => undefined }),
  } as unknown as Pool;
}
