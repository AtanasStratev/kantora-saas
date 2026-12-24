/**
 * Payments under civil contracts in the DATABASE (migration 20261224140000, ADR-0048): only on
 * a civil contract and not before it is signed; the amount is encrypted; the month's
 * calculation sums the payments of the month; only the owner and payroll see anything.
 * Amounts worked out by hand in payroll-civil.test.ts. All identifiers fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addCivilPayment,
  civilPayments,
  civilPayPreview,
  deleteCivilPayment,
} from './civil-payments';
import { createContract, createEmployee } from './employees';
import { parseFieldKeys } from './field-crypto';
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

const pay = (
  paidOn: string,
  amount: string,
  over: Partial<Parameters<typeof addCivilPayment>[4]> = {},
) => ({
  paidOn,
  amount,
  insuredElsewhere: false,
  otherInsurableIncome: '',
  selfInsuredDeclared: false,
  withholdQ4: false,
  documentNo: '',
  ...over,
});

describe('civil contract payments (ADR-0048)', () => {
  let empId = '';
  let civilId = '';
  let laborId = '';

  it('payments only on a civil contract, not before signing; amount encrypted', async () => {
    const e = await createEmployee(
      app,
      owner,
      keys,
      {
        fullName: 'Гриша Гражданов',
        idKind: 'egn',
        personId: '9999000031',
        birthDate: '1985-03-01',
        address: '',
        iban: '',
      },
      TODAY,
    );
    if (!e.ok) throw new Error(e.error);
    empId = e.id;
    const k = await createContract(app, owner, keys, empId, {
      kind: 'civil',
      number: 'ГД-1',
      signedOn: '2026-03-02',
      startDate: '2026-03-02',
      endDate: '2026-03-31',
      subject: 'Изготвяне на анализ',
      amount: '1000',
    });
    if (!k.ok) throw new Error(k.error);
    civilId = k.id;
    const l = await createContract(app, owner, keys, empId, {
      kind: 'labor',
      number: '3/2026',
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
    if (!l.ok) throw new Error(l.error);
    laborId = l.id;

    expect(await addCivilPayment(app, owner, keys, laborId, pay('2026-03-31', '500'))).toEqual({
      ok: false,
      error: 'Плащания се въвеждат само по граждански договор.',
    });
    expect(await addCivilPayment(app, owner, keys, civilId, pay('2026-03-01', '500'))).toEqual({
      ok: false,
      error: 'Плащането е преди сключването на договора.',
    });
    expect((await addCivilPayment(app, owner, keys, civilId, pay('2026-03-31', '0'))).ok).toBe(
      false,
    );
    expect(
      (
        await addCivilPayment(
          app,
          owner,
          keys,
          civilId,
          pay('2026-03-31', '1000', { documentNo: 'ПП-1' }),
        )
      ).ok,
    ).toBe(true);

    const stored = await admin.query<{ amount_enc: string }>(
      `SELECT amount_enc FROM app.civil_payment WHERE contract_id = $1`,
      [civilId],
    );
    expect(stored.rows[0]?.amount_enc).not.toContain('1000');
    const audit = await admin.query<{ n: string }>(
      `SELECT count(*) AS n FROM app.audit_log WHERE table_name = 'civil_payment' AND coalesce(new_values::text, '') LIKE '%1000.00%'`,
    );
    expect(audit.rows[0]?.n).toBe('0');
  });

  it('the month: 1000 € → 844,13 € to receive', async () => {
    const r = await civilPayPreview(app, owner, keys, empId, 2026, 3);
    if (!r.ok) throw new Error(r.error);
    expect(r.payments).toHaveLength(1);
    expect(r.payments[0]).toMatchObject({
      contractNumber: 'ГД-1',
      amount: '1000.00',
      withholdsTax: true,
    });
    expect(r.result.insurableIncome).toBe('750.00');
    expect(r.result.employeeContributions).toBe('89.85');
    expect(r.result.employerContributions).toBe('118.65');
    expect(r.result.tax).toBe('66.02');
    expect(r.result.net).toBe('844.13');
    expect(await civilPayPreview(app, owner, keys, empId, 2026, 4)).toEqual({
      ok: false,
      error: 'Няма плащания по граждански договори през месеца.',
    });
  });

  it('fourth quarter: no advance tax unless asked; the self-insured declaration', async () => {
    expect((await addCivilPayment(app, owner, keys, civilId, pay('2026-10-15', '1000'))).ok).toBe(
      true,
    );
    let r = await civilPayPreview(app, owner, keys, empId, 2026, 10);
    expect(r.ok && r.result.tax).toBe('0.00');
    expect(
      (
        await addCivilPayment(
          app,
          owner,
          keys,
          civilId,
          pay('2026-11-16', '1000', { withholdQ4: true }),
        )
      ).ok,
    ).toBe(true);
    r = await civilPayPreview(app, owner, keys, empId, 2026, 11);
    expect(r.ok && r.result.tax).toBe('66.02');
    expect(
      (
        await addCivilPayment(
          app,
          owner,
          keys,
          civilId,
          pay('2026-05-15', '1000', { selfInsuredDeclared: true }),
        )
      ).ok,
    ).toBe(true);
    r = await civilPayPreview(app, owner, keys, empId, 2026, 5);
    expect(r.ok && r.result.tax).toBe('0.00');
  });

  it('insured elsewhere with other income: only the room to the maximum', async () => {
    expect(
      (
        await addCivilPayment(
          app,
          owner,
          keys,
          civilId,
          pay('2026-06-30', '1000', { insuredElsewhere: true, otherInsurableIncome: '2000' }),
        )
      ).ok,
    ).toBe(true);
    const r = await civilPayPreview(app, owner, keys, empId, 2026, 6);
    expect(r.ok && r.result.insurableIncome).toBe('111.64');
    expect(r.ok && r.result.employeeContributions).toBe('13.38');
  });

  it('only the owner and payroll see or change payments; isolation; delete', async () => {
    const chief = await member('chief_accountant');
    expect(await civilPayments(app, chief, keys, [civilId])).toEqual([]);
    expect((await addCivilPayment(app, chief, keys, civilId, pay('2026-07-01', '100'))).ok).toBe(
      false,
    );
    const list = await civilPayments(app, owner, keys, [civilId]);
    expect(list).toHaveLength(5);
    expect((await deleteCivilPayment(app, chief, list[0]?.id ?? '')).ok).toBe(false);
    const payroll = await member('payroll');
    expect(await civilPayments(app, payroll, keys, [civilId])).toHaveLength(5);
    const other = await company();
    expect(await civilPayments(app, other, keys, [civilId])).toEqual([]);
    expect((await addCivilPayment(app, other, keys, civilId, pay('2026-07-01', '100'))).ok).toBe(
      false,
    );
    expect(await deleteCivilPayment(app, owner, list[0]?.id ?? '')).toEqual({ ok: true });
    expect(await civilPayments(app, owner, keys, [civilId])).toHaveLength(4);
  });
});
