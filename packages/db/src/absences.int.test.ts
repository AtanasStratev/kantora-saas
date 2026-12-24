/**
 * Leave and sick days in the DATABASE (migration 20261224130000, ADR-0047): the register
 * refuses overlaps and days outside the contract; the month's pay takes leave at the average
 * daily gross and the employer's sick days; the balance by year. Amounts are worked out by
 * hand in the comments. Only the owner and payroll see anything. All identifiers fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  absences,
  addAbsence,
  deleteAbsence,
  leaveSummary,
  setAnnualLeaveDays,
  setLeaveEntitlement,
} from './absences';
import { createContract, createEmployee, employee, terminateContract } from './employees';
import { parseFieldKeys } from './field-crypto';
import { payPreview, savePayrollSetting } from './payroll-preview';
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

const sick = (from: string, to: string, documentNo = 'БЛ-1', continuesPrevious = false) => ({
  kind: 'sick',
  from,
  to,
  continuesPrevious,
  documentNo,
});
const leave = (from: string, to: string) => ({
  kind: 'paid_leave',
  from,
  to,
  continuesPrevious: false,
  documentNo: '',
});

describe('leave and sick days (ADR-0047)', () => {
  let empId = '';
  let contractId = '';
  const contract = async () => {
    const e = await employee(app, owner, keys, empId);
    const k = e?.contracts.find((x) => x.id === contractId);
    if (!k) throw new Error('no contract');
    return k;
  };

  it('the register refuses bad input, overlaps and days outside the contract', async () => {
    await savePayrollSetting(app, owner, { activityRow: '70', kidDivision: '69' });
    const e = await createEmployee(
      app,
      owner,
      keys,
      {
        fullName: 'Петя Отпускова',
        idKind: 'egn',
        personId: '9999000021',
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
      number: '2/2026',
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
    contractId = k.id;

    expect(await addAbsence(app, owner, contractId, sick('2026-03-16', '2026-03-18', ''))).toEqual({
      ok: false,
      error: 'Въведете номера на болничния лист.',
    });
    expect((await addAbsence(app, owner, contractId, leave('2026-03-13', '2026-03-09'))).ok).toBe(
      false,
    );
    expect(await addAbsence(app, owner, contractId, leave('2026-01-02', '2026-01-07'))).toEqual({
      ok: false,
      error: 'Отсъствието е извън срока на договора.',
    });
    expect((await addAbsence(app, owner, contractId, leave('2026-03-09', '2026-03-13'))).ok).toBe(
      true,
    );
    expect((await addAbsence(app, owner, contractId, sick('2026-03-16', '2026-03-18'))).ok).toBe(
      true,
    );
    expect(
      await addAbsence(app, owner, contractId, sick('2026-03-13', '2026-03-13', 'БЛ-2')),
    ).toEqual({
      ok: false,
      error: 'Отсъствието се застъпва с друго, вече въведено.',
    });
    expect(await absences(app, owner, contractId)).toHaveLength(2);
  });

  it('March: 5 days leave at the February average, 2 employer sick days, 1 НОИ day', async () => {
    const r = await payPreview(app, owner, keys, empId, contractId, 2026, 3);
    if (!r.ok) throw new Error(r.error);
    expect(r.workingDays).toBe(21);
    expect(r.workedDays).toBe(13);
    expect(r.absentDays).toEqual({
      paid_leave: 5,
      sick_employer: 2,
      sick_noi: 1,
      unpaid_own: 0,
      unpaid_employer: 0,
    });
    const at = (c: string) => r.result.lines.find((l) => l.code === c);
    // base 2000 × 13/21 = 1238.095 → 1238.10
    expect(at('base')?.amount).toBe('1238.10');
    // February: 2000 for 20 of 20 days → 100 × 20/21 = 95.238095…; × 5 = 476.19 (rounded once)
    expect(at('paid_leave')?.amount).toBe('476.19');
    expect(at('paid_leave')?.basis).toContain('февруари 2026');
    expect(r.result.gross).toBe('1714.29');
    // March: 1238.10 / 13 = 95.2385 (not below 2000 / 21 = 95.2381); 2 × 70 % → 133.33
    expect(at('sick_employer1')?.amount).toBe('133.33');
    expect(r.result.insurableIncome).toBe('1847.62');
    // 154.83 + 40.65 + 59.12
    expect(r.result.employeeContributions).toBe('254.60');
    // 1714.29 − 254.60 = 1459.69 → 145.97
    expect(r.result.tax).toBe('145.97');
    expect(r.result.net).toBe('1447.05');
    // 550.66 / 21 = 26.22 × 4.8 % = 1.26
    expect(at('employer_health_sick')?.amount).toBe('1.26');
  });

  it('a continuation sheet has no employer days', async () => {
    expect(
      (await addAbsence(app, owner, contractId, sick('2026-03-19', '2026-03-20', 'БЛ-1а', true)))
        .ok,
    ).toBe(true);
    const r = await payPreview(app, owner, keys, empId, contractId, 2026, 3);
    if (!r.ok) throw new Error(r.error);
    expect(r.absentDays.sick_employer).toBe(2);
    expect(r.absentDays.sick_noi).toBe(3);
  });

  it('leave balance by year; contract days and an entitlement for the year', async () => {
    let s = await leaveSummary(app, owner, await contract(), TODAY);
    if (!s.ok) throw new Error(s.error);
    expect(s.years).toEqual([
      expect.objectContaining({
        year: 2026,
        entitled: 20,
        used: 5,
        remaining: 15,
        basis: 'КТ, чл. 155, ал. 4',
      }),
    ]);
    expect(await setAnnualLeaveDays(app, owner, contractId, '19', TODAY)).toEqual({
      ok: false,
      error: 'Платеният годишен отпуск е не по-малко от 20 работни дни (КТ, чл. 155, ал. 4).',
    });
    expect((await setAnnualLeaveDays(app, owner, contractId, '25', TODAY)).ok).toBe(true);
    s = await leaveSummary(app, owner, await contract(), TODAY);
    expect(s.ok && s.years[0]?.entitled).toBe(25);
    expect(
      (
        await setLeaveEntitlement(app, owner, contractId, {
          year: '2026',
          days: '12',
          basis: 'НРВПО, чл. 33',
        })
      ).ok,
    ).toBe(true);
    s = await leaveSummary(app, owner, await contract(), TODAY);
    expect(s.ok && s.years[0]).toMatchObject({
      entitled: 12,
      remaining: 7,
      basis: 'НРВПО, чл. 33',
    });
  });

  it('a contract cannot end before an absence; absences can be deleted', async () => {
    expect(
      await terminateContract(app, owner, contractId, '2026-03-17', 'чл. 325, ал. 1, т. 1 КТ'),
    ).toEqual({
      ok: false,
      error: 'Има отпуски или болнични извън новия срок на договора.',
    });
    const list = await absences(app, owner, contractId);
    const last = list[list.length - 1];
    if (!last) throw new Error('none');
    expect(await deleteAbsence(app, owner, last.id)).toEqual({ ok: true });
    expect(await absences(app, owner, contractId)).toHaveLength(2);
  });

  it('only the owner and payroll see or change absences; isolation', async () => {
    const chief = await member('chief_accountant');
    expect(await absences(app, chief, contractId)).toEqual([]);
    expect((await addAbsence(app, chief, contractId, leave('2026-05-04', '2026-05-05'))).ok).toBe(
      false,
    );
    const list = await absences(app, owner, contractId);
    expect((await deleteAbsence(app, chief, list[0]?.id ?? '')).ok).toBe(false);
    const payroll = await member('payroll');
    expect(await absences(app, payroll, contractId)).toHaveLength(2);
    const other = await company();
    expect(await absences(app, other, contractId)).toEqual([]);
    expect((await addAbsence(app, other, contractId, leave('2026-05-04', '2026-05-05'))).ok).toBe(
      false,
    );
  });
});
