import { existsSync } from 'node:fs';
import pg from 'pg';
import { startCompanyIn } from '../../packages/db/src/test-year';

if (existsSync('.env')) process.loadEnvFile('.env');

/**
 * A new company starts in the current calendar year. Tests written for 2026 move the new,
 * still empty company there, so they do not depend on the day they run.
 */
export async function startIn(companyName: string, year: number): Promise<void> {
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  try {
    const r = await admin.query<{ id: string }>('SELECT id FROM app.company WHERE name = $1', [
      companyName,
    ]);
    if (r.rows.length !== 1 || !r.rows[0]) throw new Error(`company ${companyName}`);
    await startCompanyIn(admin, r.rows[0].id, year);
  } finally {
    await admin.end();
  }
}
