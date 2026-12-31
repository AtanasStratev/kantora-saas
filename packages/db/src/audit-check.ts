import type { Pool, PoolClient } from 'pg';

/**
 * The check of the audit log (ADR-0067). The log is a chain of hashes per office; the database
 * reads it from the first row and compares it with the last good check. `pool` here is the one
 * of the background process: its role may run these functions and sees no table.
 */
export type AuditCheckResult = 'ok' | 'changed' | 'missing';
export type AuditCheck = {
  officeId: string | null;
  checkedAt: Date;
  result: AuditCheckResult;
  /** Rows read up to the end, or up to the first one that does not match. */
  rows: number;
  /** The first row that does not match (`changed` only). */
  brokenId: string | null;
  /** The last row read and its hash: written outside the database too (ADR-0077). */
  headId: string | null;
  headHash: string | null;
};

/** null: the chain of records of no office. */
export async function auditChains(
  pool: Pool,
): Promise<{ officeId: string | null; checkedAt: Date | null }[]> {
  const r = await pool.query<{ office_id: string | null; checked_at: Date | null }>(
    'SELECT office_id, checked_at FROM app.audit_chains()',
  );
  return r.rows.map((x) => ({ officeId: x.office_id, checkedAt: x.checked_at }));
}

const COLUMNS = `office_id, checked_at, result, row_count::int AS rows, broken_id::text,
  head_id::text, encode(head_hash, 'hex') AS head_hash`;
type Row = {
  office_id: string | null;
  checked_at: Date;
  result: AuditCheckResult;
  rows: number;
  broken_id: string | null;
  head_id: string | null;
  head_hash: string | null;
};
const toCheck = (r: Row): AuditCheck => ({
  officeId: r.office_id,
  checkedAt: r.checked_at,
  result: r.result,
  rows: r.rows,
  brokenId: r.broken_id,
  headId: r.head_id,
  headHash: r.head_hash,
});

export async function checkAuditChain(pool: Pool, officeId: string | null): Promise<AuditCheck> {
  const r = await pool.query<Row>(`SELECT ${COLUMNS} FROM app.check_audit_chain($1)`, [officeId]);
  const row = r.rows[0];
  if (!row) throw new Error('app.check_audit_chain returned no row');
  return toCheck(row);
}

/** The last check of the current office, inside `withTenant`; RLS gives it to the owner only. */
export async function lastAuditCheck(client: PoolClient): Promise<AuditCheck | null> {
  const r = await client.query<Row>(
    `SELECT ${COLUMNS} FROM app.audit_check WHERE office_id = app.current_office_id()
     ORDER BY id DESC LIMIT 1`,
  );
  return r.rows[0] ? toCheck(r.rows[0]) : null;
}
