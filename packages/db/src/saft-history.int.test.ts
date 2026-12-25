/**
 * History of the SAF-T files and the lock state of their period (ADR-0061): append-only,
 * written under the user's own name, isolated per company.
 */
import { randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { logSaftFile, saftFileHistory, saftPeriodLock } from './saft-history';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const YEAR = new Date().getFullYear();
const EIK = `9999${String(Date.now()).slice(-5)}`;
const SHA = 'a'.repeat(64);

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let other: Ctx;

async function company(name: string, fullName: string): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, fullName, `${userId}@test.local`],
  );
  await admin.query('UPDATE app.users SET full_name = $2 WHERE id = $1', [userId, fullName]);
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('История') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company($1) AS id`, [name])).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

const lockMonth = (month: number) =>
  withTenant(app, owner, (c) =>
    c.query(
      `UPDATE app.period p SET locked_at = now(), locked_by = $3
       FROM app.fiscal_year fy
       WHERE fy.id = p.fiscal_year_id AND fy.year = $1 AND p.month = $2`,
      [YEAR, month, owner.userId],
    ),
  );

beforeAll(async () => {
  owner = await company('SAF-T история ООД', 'Мария Тестова');
  other = await company('Друга ООД', 'Иван Друг');
});

afterAll(async () => {
  await admin.end();
  await app.end();
});

describe('SAF-T file history (ADR-0061)', () => {
  it('knows which months of a period are open', async () => {
    const jan = { from: `${YEAR}-01-01`, to: `${YEAR}-01-31` };
    expect(await withTenant(app, owner, (c) => saftPeriodLock(c, jan.from, jan.to))).toEqual({
      locked: false,
      open: [`01.${YEAR}`],
    });
    await lockMonth(1);
    await lockMonth(2);
    expect(await withTenant(app, owner, (c) => saftPeriodLock(c, jan.from, jan.to))).toEqual({
      locked: true,
      open: [],
    });
    // A request across months: only the open ones are named.
    const q = await withTenant(app, owner, (c) =>
      saftPeriodLock(c, `${YEAR}-02-15`, `${YEAR}-03-10`),
    );
    expect(q).toEqual({ locked: false, open: [`03.${YEAR}`] });
    // A year that has no accounting periods is not "locked".
    expect(
      await withTenant(app, owner, (c) => saftPeriodLock(c, '1990-01-01', '1990-12-31')),
    ).toEqual({ locked: false, open: [] });
  });

  it('keeps every download and check, newest first, with who and the lock state', async () => {
    await withTenant(app, owner, async (c) => {
      await logSaftFile(c, {
        action: 'download',
        kind: 'monthly',
        from: `${YEAR}-01-01`,
        to: `${YEAR}-01-31`,
        version: '1.0.3',
        fileName: `${EIK}_01_${YEAR}.xml`,
        bytes: 2048,
        sha256: SHA,
      });
      await logSaftFile(c, {
        action: 'check',
        kind: 'annual',
        from: `${YEAR}-01-01`,
        to: `${YEAR}-12-31`,
        version: '1.0.3',
        fileName: `${EIK}_${YEAR}.xml`,
        bytes: 4096,
        sha256: 'b'.repeat(64),
        findings: 2,
      });
    });
    // The same check again (a reloaded page) is not written twice.
    await withTenant(app, owner, (c) =>
      logSaftFile(c, {
        action: 'check',
        kind: 'annual',
        from: `${YEAR}-01-01`,
        to: `${YEAR}-12-31`,
        version: '1.0.3',
        fileName: `${EIK}_${YEAR}.xml`,
        bytes: 4096,
        sha256: 'b'.repeat(64),
        findings: 2,
      }),
    );
    const rows = await withTenant(app, owner, (c) => saftFileHistory(c));
    expect(rows.map((r) => [r.action, r.kind, r.periodLocked, r.findings, r.user])).toEqual([
      ['check', 'annual', false, 2, 'Мария Тестова'],
      ['download', 'monthly', true, null, 'Мария Тестова'],
    ]);
    expect(rows[1]).toMatchObject({ fileName: `${EIK}_01_${YEAR}.xml`, bytes: 2048, sha256: SHA });
    const audited = await admin.query(
      `SELECT count(*)::int AS n FROM app.audit_log WHERE table_name = 'saft_file_log'
       AND row_pk->>'id' = ANY($1::text[])`,
      [rows.map((r) => r.id)],
    );
    expect(audited.rows[0].n).toBe(2);
  });

  it('is append-only, under the own name, and invisible to another company', async () => {
    await expect(
      withTenant(app, owner, (c) => c.query(`UPDATE app.saft_file_log SET bytes = 1`)),
    ).rejects.toThrow();
    await expect(
      withTenant(app, owner, (c) => c.query(`DELETE FROM app.saft_file_log`)),
    ).rejects.toThrow();
    // A row in someone else's name is refused.
    await expect(
      withTenant(app, owner, (c) =>
        c.query(
          `INSERT INTO app.saft_file_log (office_id, company_id, action, kind, period_from,
             period_to, version, file_name, bytes, sha256, period_locked, created_by)
           VALUES ($1, $2, 'download', 'monthly', $3, $3, '1.0.3', $4, 1, $5, false, $6)`,
          [
            owner.officeId,
            owner.companyId,
            `${YEAR}-01-01`,
            `${EIK}_01_${YEAR}.xml`,
            SHA,
            other.userId,
          ],
        ),
      ),
    ).rejects.toThrow();
    expect(await withTenant(app, other, (c) => saftFileHistory(c))).toEqual([]);
  });
});
