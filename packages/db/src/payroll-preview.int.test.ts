/**
 * Company payroll settings and the month's pay preview in the DATABASE (migration
 * 20261224120000, ADR-0046): parameters, calendar, contract terms and settings come
 * together; amounts are worked out by hand in the comments. Only the owner and payroll
 * see or change the settings; isolation. All identifiers fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { addContractTerm, createContract, createEmployee } from './employees';
import { parseFieldKeys } from './field-crypto';
import { payPreview, payrollSetting, savePayrollSetting } from './payroll-preview';
import { withTenant, withUser, type TenantContext } from './tenant';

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
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('pay preview (ADR-0046)', () => {
  let empId = '';
  let contractId = '';

  it('needs the company settings first', async () => {
    const e = await createEmployee(
      app,
      owner,
      keys,
      {
        fullName: 'Елена Тестова',
        idKind: 'egn',
        personId: '9999000011',
        birthDate: '1985-03-01',
        address: '',
        iban: '',
      },
      TODAY,
    );
    if (!e.ok) throw new Error(e.error);
    empId = e.id;
    const k = await createContract(app, owner, keys, empId, {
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
        seniorityPercent: '3',
      },
    });
    if (!k.ok) throw new Error(k.error);
    contractId = k.id;
    expect(await payPreview(app, owner, keys, empId, contractId, 2026, 1)).toEqual({
      ok: false,
      error: 'Въведете основната дейност на фирмата в настройките за ТРЗ.',
    });
    expect((await savePayrollSetting(app, owner, { activityRow: '0', kidDivision: '69' })).ok).toBe(
      false,
    );
    expect((await savePayrollSetting(app, owner, { activityRow: '70', kidDivision: '6' })).ok).toBe(
      false,
    );
    expect(await savePayrollSetting(app, owner, { activityRow: '70', kidDivision: '69' })).toEqual({
      ok: true,
    });
    expect(await payrollSetting(app, owner)).toEqual({ activityRow: 70, kidDivision: '69' });
  });

  it('January: hired on the 6th, 19 of 20 working days (1 and 2 January are off)', async () => {
    const r = await payPreview(app, owner, keys, empId, contractId, 2026, 1);
    if (!r.ok) throw new Error(r.error);
    expect(r.workingDays).toBe(20);
    expect(r.workedDays).toBe(19);
    expect(r.group).toBe(2);
    expect(r.minInsurableIncome).toBe('550.66');
    // 2000 × 19/20 = 1900.00; 3 % = 57.00
    expect(r.result.gross).toBe('1957.00');
    // 8.38 % → 163.9966 → 164.00; 2.2 % → 43.054 → 43.05; 3.2 % → 62.624 → 62.62
    expect(r.result.employeeContributions).toBe('269.67');
    // 1957 − 269.67 = 1687.33 → 168.733 → 168.73
    expect(r.result.tax).toBe('168.73');
    expect(r.result.net).toBe('1518.60');
    // ТЗПБ for КИД 69: 0.4 % → 7.828 → 7.83
    expect(r.result.lines.find((l) => l.code === 'employer_tzpb')?.amount).toBe('7.83');
  });

  it('August: a raise from the 17th splits the month by days; new minimum table', async () => {
    const t = await addContractTerm(app, owner, keys, contractId, {
      validFrom: '2026-08-17',
      positionName: 'Счетоводител',
      positionCode: '24111001',
      salary: '2200',
      hoursPerDay: '8',
      seniorityPercent: '3',
      agreementNo: 'ДС-1',
    });
    expect(t.ok).toBe(true);
    const r = await payPreview(app, owner, keys, empId, contractId, 2026, 8);
    if (!r.ok) throw new Error(r.error);
    expect(r.workingDays).toBe(21);
    expect(r.minInsurableIncome).toBe('826.00');
    // 2000 × 10/21 + 2200 × 11/21 = 2104.7619 → 2104.76; 3 % of each → 63.1428 → 63.14
    expect(r.result.lines.find((l) => l.code === 'base')?.amount).toBe('2104.76');
    expect(r.result.gross).toBe('2167.90');
    expect(r.result.insurableIncome).toBe('2167.90');
  });

  it('January 2027: the values of the new year', async () => {
    const r = await payPreview(app, owner, keys, empId, contractId, 2027, 1);
    if (!r.ok) throw new Error(r.error);
    // 21 weekdays, 1 January is a Friday.
    expect(r.workingDays).toBe(20);
    expect(r.minInsurableIncome).toBe('879.00');
    // 2200 + 3 % = 2266.00
    expect(r.result.gross).toBe('2266.00');
    // 8.38 % → 189.8908 → 189.89; 2.2 % → 49.852 → 49.85; 3.2 % → 72.512 → 72.51
    expect(r.result.employeeContributions).toBe('312.25');
    // 2266 − 312.25 = 1953.75 → 195.375 → 195.38
    expect(r.result.tax).toBe('195.38');
    expect(r.result.net).toBe('1758.37');
    // ТЗПБ for КИД 69 stays 0.4 % → 9.064 → 9.06
    expect(r.result.lines.find((l) => l.code === 'employer_tzpb')?.amount).toBe('9.06');
  });

  it('refuses months without parameters and before 2026', async () => {
    const r = await payPreview(app, owner, keys, empId, contractId, 2028, 1);
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain('Няма параметри по закон за 01.2028 г.');
    expect((await payPreview(app, owner, keys, empId, contractId, 2025, 12)).ok).toBe(false);
  });

  it('only the owner and payroll see and change the settings; isolation', async () => {
    const chief = await member('chief_accountant');
    expect(await payrollSetting(app, chief)).toBeNull();
    expect(await savePayrollSetting(app, chief, { activityRow: '1', kidDivision: '01' })).toEqual({
      ok: false,
      error: 'Нямате право да променяте данните за ТРЗ.',
    });
    const payroll = await member('payroll');
    expect(await payrollSetting(app, payroll)).toEqual({ activityRow: 70, kidDivision: '69' });
    const other = await company();
    expect(await payrollSetting(app, other)).toBeNull();
    expect((await payPreview(app, other, keys, empId, contractId, 2026, 1)).ok).toBe(false);
  });
});
