/**
 * Comparison with the pilot's payroll (docs/phase7-plan.md step 12, ADR-0053). The sample in
 * docs/pilot/payroll-template/ is fictitious and worked out by hand (ADR-0046 examples); the
 * real data in pilot-data/payroll/ is not in Git, and its test runs only where it exists.
 */
import { comparePilot, pilotReport } from '@kantora/domain';
import { randomBytes, randomUUID } from 'node:crypto';
import { existsSync, writeFileSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';
import { afterAll, describe, expect, it } from 'vitest';
import { parseFieldKeys } from './field-crypto';
import { loadPilotDir, runPilot } from './pilot-payroll';
import { withTenant, withUser } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

async function freshCompany() {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Пилот', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Пилот')  AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('Пилот ООД') AS id`)).rows[0]!.id,
  );
  const tenant = { userId, officeId, companyId };
  await withTenant(app, tenant, async (c) => {
    for (;;) {
      const y = (
        await c.query<{ max: number | null }>('SELECT max(year) AS max FROM app.fiscal_year')
      ).rows[0]!;
      if ((y.max ?? 9999) < 2026)
        await c.query('SELECT app.add_fiscal_year($1)', [(y.max ?? 0) + 1]);
      else break;
    }
  });
  return tenant;
}

async function compare(dir: string) {
  const data = loadPilotDir(dir);
  const actual = await runPilot(app, await freshCompany(), keys, data);
  const r = comparePilot(data.results, actual);
  return { data, r, report: pilotReport(data.results, r) };
}

describe('comparison with the pilot (ADR-0053)', () => {
  it('the fictitious sample matches to the cent', async () => {
    const { r, report } = await compare(join(process.cwd(), 'docs/pilot/payroll-template'));
    expect(report).toContain('Всичко съвпада до цент.');
    expect(r.compared).toBe(24);
    expect(r.diffs).toEqual([]);
  });

  it('the demo company matches the independent calculation (scripts/pilot-expected.py)', async () => {
    const dir = join(process.cwd(), 'docs/pilot/demo-company');
    const { r, report } = await compare(dir);
    expect(r.compared).toBe(174);
    expect(r.diffs, report).toEqual([]);
  });

  const real = join(process.cwd(), 'pilot-data/payroll');
  it.skipIf(!existsSync(join(real, 'rezultati.csv')))(
    'the pilot’s data (pilot-data/payroll)',
    async () => {
      const { r, report } = await compare(real);
      writeFileSync(join(real, 'report.md'), report, 'utf8');
      expect(r.diffs, report).toEqual([]);
    },
  );
});
