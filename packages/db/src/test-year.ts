import type { Pool } from 'pg';

/**
 * Test helper: a new company starts in the current calendar year (app.create_company). Tests
 * written for given years move that empty year, so they give the same result every year.
 * For the superuser of the test database only.
 */
export async function startCompanyIn(admin: Pool, companyId: string, year: number): Promise<void> {
  const c = await admin.connect();
  try {
    await c.query('BEGIN');
    await c.query(`SET LOCAL session_replication_role = replica`); // no triggers
    const y = await c.query(
      `UPDATE app.fiscal_year
       SET year = $2, start_date = make_date($2, 1, 1), end_date = make_date($2, 12, 31),
           ledger_currency = CASE WHEN $2 <= 2025 THEN 'BGN' ELSE 'EUR' END::app.ledger_currency
       WHERE company_id = $1`,
      [companyId, year],
    );
    if (y.rowCount !== 1) throw new Error('startCompanyIn: the company must have one year');
    await c.query(
      `UPDATE app.period
       SET start_date = make_date($2, month, 1),
           end_date = (make_date($2, month, 1) + interval '1 month - 1 day')::date
       WHERE company_id = $1`,
      [companyId, year],
    );
    await c.query('COMMIT');
  } catch (err) {
    await c.query('ROLLBACK');
    throw err;
  } finally {
    c.release();
  }
}
