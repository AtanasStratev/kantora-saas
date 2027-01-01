/**
 * The payroll register in the DATABASE (migration 20261224150000, ADR-0049): calculate →
 * approve; an approved version never changes and a correction is a new version with a reason;
 * a locked month accepts nothing; the register's totals are the sums of the slips; the civil
 * contracts of a person with a labour contract in the same company are insured on another
 * ground. Amounts worked out by hand in the comments. All identifiers fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import Decimal from 'decimal.js';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addCivilPayment } from './civil-payments';
import { createContract, createEmployee } from './employees';
import { parseFieldKeys } from './field-crypto';
import { savePayrollSetting } from './payroll-preview';
import {
  approvePayrollRun,
  calculatePayrollRun,
  deletePayrollDraft,
  payrollRun,
  payrollRuns,
} from './payroll-runs';
import { withTenant, withUser, type TenantContext } from './tenant';
import { startCompanyIn } from './test-year';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());
const TODAY = '2026-12-18';

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;

async function newUser() {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  return userId;
}

async function company(): Promise<Ctx> {
  const userId = await newUser();
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('ТРЗ') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('Заплати ООД') AS id`)).rows[0]!.id,
  );
  await startCompanyIn(admin, companyId, 2026);
  return { userId, officeId, companyId };
}

async function member(role: string): Promise<Ctx> {
  const userId = await newUser();
  const token = randomBytes(16).toString('hex');
  await withTenant(app, owner, (c) =>
    c.query(
      'INSERT INTO app.invitation (office_id, email, role, token_hash, invited_by) VALUES ($1, $2, $3, $4, $5)',
      [
        owner.officeId,
        `${userId}@test.local`,
        role,
        createHash('sha256').update(token).digest(),
        owner.userId,
      ],
    ),
  );
  await withUser(app, userId, (c) => c.query('SELECT app.accept_invitation($1)', [token]));
  await withTenant(app, owner, (c) =>
    c.query('INSERT INTO app.company_access VALUES ($1, $2, $3)', [
      owner.officeId,
      userId,
      owner.companyId,
    ]),
  );
  return { userId, officeId: owner.officeId, companyId: owner.companyId };
}

beforeAll(async () => {
  owner = await company();
  await withTenant(app, owner, async (c) => {
    for (;;) {
      const y = (
        await c.query<{ max: number | null }>('SELECT max(year) AS max FROM app.fiscal_year')
      ).rows[0]!;
      if ((y.max ?? 9999) < 2026)
        await c.query('SELECT app.add_fiscal_year($1)', [(y.max ?? 0) + 1]);
      else break;
    }
  });
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

const person = async (fullName: string, personId: string) => {
  const e = await createEmployee(
    app,
    owner,
    keys,
    { fullName, idKind: 'egn', personId, birthDate: '1985-03-01', address: '', iban: '' },
    TODAY,
  );
  if (!e.ok) throw new Error(e.error);
  return e.id;
};
const civil = async (employeeId: string, number: string) => {
  const k = await createContract(app, owner, keys, employeeId, {
    kind: 'civil',
    number,
    signedOn: '2026-03-02',
    startDate: '2026-03-02',
    endDate: '2026-03-31',
    subject: 'Анализ',
    amount: '1000',
  });
  if (!k.ok) throw new Error(k.error);
  const p = await addCivilPayment(app, owner, keys, k.id, {
    paidOn: '2026-03-31',
    amount: '1000',
    insuredElsewhere: false,
    otherInsurableIncome: '',
    selfInsuredDeclared: false,
    withholdQ4: false,
    documentNo: '',
  });
  if (!p.ok) throw new Error(p.error);
};

describe('payroll register (ADR-0049)', () => {
  let v1 = '';

  it('a missing setting stops the calculation with the reason per person', async () => {
    const a = await person('Анна Трудова', '9999000041');
    const k = await createContract(app, owner, keys, a, {
      kind: 'labor',
      number: '1/2026',
      signedOn: '2026-01-05',
      startDate: '2026-01-06',
      endDate: null,
      term: {
        positionName: 'Счетоводител',
        positionCode: '24111001',
        salary: '2000',
        hoursPerDay: '8',
      },
    });
    if (!k.ok) throw new Error(k.error);
    await civil(a, 'ГД-А');
    await civil(await person('Борис Граждански', '9999000042'), 'ГД-Б');
    const r = await calculatePayrollRun(app, owner, keys, 2026, 3, '');
    expect(r.ok).toBe(false);
    expect(!r.ok && r.problems).toEqual([
      {
        employee: 'Анна Трудова, Трудов договор № 1/2026',
        error: 'Въведете основната дейност на фирмата в настройките за ТРЗ.',
      },
    ]);
    expect(await payrollRuns(app, owner, 2026, 3)).toEqual([]);
  });

  it('March: one labour slip and two civil slips; totals = sums of the slips', async () => {
    await savePayrollSetting(app, owner, { activityRow: '70', kidDivision: '69' });
    const r = await calculatePayrollRun(app, owner, keys, 2026, 3, '');
    if (!r.ok) throw new Error(JSON.stringify(r));
    v1 = r.id;
    const run = await payrollRun(app, owner, keys, v1);
    if (!run) throw new Error('no run');
    expect(run).toMatchObject({ version: 1, status: 'draft' });
    expect(run.slips.map((s) => [s.employeeName, s.kind])).toEqual([
      ['Анна Трудова', 'labor'],
      ['Анна Трудова', 'civil'],
      ['Борис Граждански', 'civil'],
    ]);
    const [labor, annaCivil, boris] = run.slips;
    // 2000 for 21 of 21 days: 8.38 % + 2.2 % + 3.2 % = 275.60; tax (2000 − 275.60) × 10 % = 172.44
    expect(labor).toMatchObject({
      gross: '2000.00',
      employeeContributions: '275.60',
      tax: '172.44',
      net: '1551.96',
    });
    // Labour 2000 first under the maximum 2111.64: the civil contract is insured on 111.64 (т. 6)
    expect(annaCivil).toMatchObject({ insurableIncome: '111.64', employeeContributions: '13.38' });
    // 1000 alone: 750 insured, 89.85 withheld, 844.13 to receive
    expect(boris).toMatchObject({ insurableIncome: '750.00', net: '844.13' });
    for (const f of [
      'gross',
      'employeeContributions',
      'employerContributions',
      'tax',
      'net',
      'payable',
    ] as const) {
      expect(run.totals[f]).toBe(
        run.slips.reduce((s, x) => s.plus(x[f]), new Decimal(0)).toFixed(2),
      );
    }
    expect(run.totals.gross).toBe('4000.00');
    // The slip is stored encrypted.
    const raw = await admin.query<{ data_enc: string }>(
      'SELECT data_enc FROM app.payroll_slip WHERE run_id = $1',
      [v1],
    );
    expect(
      raw.rows.every((x) => !x.data_enc.includes('Анна') && !x.data_enc.includes('2000')),
    ).toBe(true);
  });

  it('a draft is recalculated in place; approval makes it final', async () => {
    const again = await calculatePayrollRun(app, owner, keys, 2026, 3, '');
    expect(again).toEqual({ ok: true, id: v1 });
    expect(await approvePayrollRun(app, owner, keys, v1)).toEqual({ ok: true });
    expect(await approvePayrollRun(app, owner, keys, v1)).toEqual({
      ok: false,
      error: 'Ведомостта вече е одобрена.',
    });
    expect(await deletePayrollDraft(app, owner, v1)).toEqual({
      ok: false,
      error: 'Одобрена ведомост не се изтрива; поправката е нова версия.',
    });
    await expect(
      withTenant(app, owner, (c) =>
        c.query('DELETE FROM app.payroll_slip WHERE run_id = $1', [v1]),
      ),
    ).rejects.toThrow('Фишовете на одобрена ведомост не се променят.');
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.payroll_run SET reason = 'x' WHERE id = $1`, [v1]),
      ),
    ).rejects.toThrow('Одобрена ведомост не се променя');
  });

  it('a correction is version 2 with a reason; approving it supersedes version 1', async () => {
    expect(await calculatePayrollRun(app, owner, keys, 2026, 3, '')).toEqual({
      ok: false,
      error: 'Ведомостта за месеца е одобрена. За поправка въведете основание.',
    });
    const r = await calculatePayrollRun(app, owner, keys, 2026, 3, 'Пропуснат болничен');
    if (!r.ok) throw new Error(r.error);
    expect(await approvePayrollRun(app, owner, keys, r.id)).toEqual({ ok: true });
    const runs = await payrollRuns(app, owner, 2026, 3);
    expect(runs.map((x) => [x.version, x.status, x.reason])).toEqual([
      [2, 'approved', 'Пропуснат болничен'],
      [1, 'superseded', ''],
    ]);
  });

  const asSystem = async (sql: string, params: unknown[]) => {
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.system_actor', 'test:payroll-runs', true)`);
      await c.query(sql, params);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
  };

  it('a locked month accepts nothing', async () => {
    await asSystem(
      `UPDATE app.period p SET locked_at = now(), locked_by = $2 FROM app.fiscal_year y
       WHERE p.fiscal_year_id = y.id AND y.company_id = $1 AND y.year = 2026 AND p.month = 3`,
      [owner.companyId, owner.userId],
    );
    expect(await calculatePayrollRun(app, owner, keys, 2026, 3, 'Още една')).toEqual({
      ok: false,
      error: 'Периодът е заключен: ведомостта не може да се променя.',
    });
    await asSystem(
      `UPDATE app.period p SET locked_at = NULL, locked_by = NULL FROM app.fiscal_year y
       WHERE p.fiscal_year_id = y.id AND y.company_id = $1 AND y.year = 2026 AND p.month = 3`,
      [owner.companyId],
    );
  });

  it('only the owner and payroll see slips or change registers; isolation', async () => {
    const chief = await member('chief_accountant');
    // Accountants see the versions (to post them, ADR-0050), never the slips.
    expect(await payrollRuns(app, chief, 2026, 3)).toHaveLength(2);
    expect((await payrollRun(app, chief, keys, v1))?.slips).toEqual([]);
    const reader = await member('read_only');
    expect(await payrollRuns(app, reader, 2026, 3)).toEqual([]);
    const draft = await calculatePayrollRun(app, owner, keys, 2026, 3, 'Проверка');
    if (!draft.ok) throw new Error(draft.error);
    expect((await approvePayrollRun(app, chief, keys, draft.id)).ok).toBe(false);
    expect((await deletePayrollDraft(app, chief, draft.id)).ok).toBe(false);
    const payroll = await member('payroll');
    expect(await payrollRuns(app, payroll, 2026, 3)).toHaveLength(3);
    const other = await company();
    expect(await payrollRuns(app, other, 2026, 3)).toEqual([]);
    expect(await deletePayrollDraft(app, owner, draft.id)).toEqual({ ok: true });
  });
});
