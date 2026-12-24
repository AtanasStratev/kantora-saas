/**
 * Loads the demo company of the payroll comparison (docs/pilot/demo-company, ADR-0053) into the
 * demo office of `pnpm db:seed`, so it can be opened in the app: 10 employees, their absences
 * and the approved registers for January-March 2026. Runs through the same functions and RLS
 * as the app. Idempotent: an existing company of that name is left as it is.
 *
 *   pnpm db:seed:payroll
 */
import { comparePilot, pilotReport } from '@kantora/domain';
import { parseFieldKeys } from './field-crypto';
import { loadPilotDir, runPilot } from './pilot-payroll';
import { withTenant } from './tenant';
import { join } from 'node:path';
import pg from 'pg';
import { expect, it } from 'vitest';

const NAME = 'Демо Счетоводство ООД';
const TAG = (process.env.DEMO_TAG ?? '').replace(/[^a-z0-9]/gi, '').toLowerCase();
const mail = (local: string) => `${local}${TAG ? `-${TAG}` : ''}@kantora.test`;
const OFFICE = `Демо кантора${TAG ? ` ${TAG}` : ''}`;

it('loads the payroll demo company', async () => {
  const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
  const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
  try {
    const users = await admin.query<{ email: string; id: string }>(
      `SELECT email, id FROM auth."user" WHERE email = ANY($1)`,
      [[mail('demo-owner'), mail('demo-chief'), mail('demo-trz'), mail('demo-accountant')]],
    );
    const id = (local: string) => users.rows.find((u) => u.email === mail(local))?.id;
    const ownerId = id('demo-owner');
    const office = await admin.query<{ id: string }>(
      `SELECT o.id FROM app.office o JOIN app.office_membership m ON m.office_id = o.id
        WHERE o.name = $1 AND m.user_id = $2`,
      [OFFICE, ownerId],
    );
    const officeId = office.rows[0]?.id;
    if (!ownerId || !officeId)
      throw new Error('Първо пуснете pnpm db:seed (демо кантората липсва).');
    const exists = await admin.query(
      `SELECT 1 FROM app.company WHERE office_id = $1 AND name = $2`,
      [officeId, NAME],
    );
    if (exists.rowCount) {
      console.log(`${NAME} вече е заредена в ${OFFICE}.`);
      return;
    }
    const owner = { userId: ownerId, officeId };
    const companyId = await withTenant(app, owner, async (c) => {
      const co = (await c.query<{ id: string }>('SELECT app.create_company($1) AS id', [NAME]))
        .rows[0];
      if (!co) throw new Error('create_company');
      for (const who of ['demo-chief', 'demo-trz', 'demo-accountant']) {
        const u = id(who);
        if (u) {
          await c.query(
            'INSERT INTO app.company_access VALUES ($1, $2, $3) ON CONFLICT DO NOTHING',
            [officeId, u, co.id],
          );
        }
      }
      return co.id;
    });
    const keys = parseFieldKeys(
      process.env.FIELD_ENCRYPTION_KEYS ?? '',
      process.env.FIELD_ENCRYPTION_CURRENT ?? '',
      process.env.FIELD_INDEX_KEY ?? '',
    );
    const data = loadPilotDir(join(process.cwd(), 'docs/pilot/demo-company'));
    const actual = await runPilot(app, { ...owner, companyId }, keys, data);
    const r = comparePilot(data.results, actual);
    console.log(`${NAME}: ${data.employees.length} служители, ведомости за 01–03.2026 (одобрени).`);
    console.log(pilotReport(data.results, r));
    expect(r.diffs).toEqual([]);
  } finally {
    await Promise.all([admin.end(), app.end()]);
  }
}, 120_000);
