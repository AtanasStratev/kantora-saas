/**
 * Employees and contracts in the DATABASE (migration 20261224100000, ADR-0044): personal
 * data and sums are stored only encrypted (table and audit log), duplicates are found by
 * the blind index, terms are versions by date inside the contract, only the owner and
 * payroll see anything; isolation. Keys are random per run; all identifiers fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import {
  addContractTerm,
  createContract,
  createEmployee,
  employee,
  employees,
  terminateContract,
  updateEmployee,
} from './employees';
import { parseFieldKeys } from './field-crypto';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());
const TODAY = '2026-12-18';

// Fictitious: ten digits that are no one's ЕГН (format check only, ADR-0044).
const EGN_1 = '9999000001';
const EGN_2 = '9999000002';
const IBAN = (() => {
  const bban = 'TEST00000000000077';
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
})();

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

const person = (over: Partial<Parameters<typeof createEmployee>[3]> = {}) => ({
  fullName: '  Иван   Тестов Петров ',
  idKind: 'egn' as const,
  personId: EGN_1,
  birthDate: '1959-12-31',
  address: 'гр. Тестово, ул. Първа 1',
  iban: IBAN,
  ...over,
});

const labor = {
  kind: 'labor' as const,
  number: '7/2026',
  signedOn: '2026-01-05',
  startDate: '2026-01-06',
  endDate: null,
  term: {
    positionName: 'Счетоводител',
    positionCode: '24111001',
    salary: '1 800,00',
    hoursPerDay: '8',
  },
};

describe('employees (ADR-0044)', () => {
  let empId = '';
  let contractId = '';

  it('stores the ЕГН, address, IBAN and wages only encrypted: not in the tables, not in the audit log', async () => {
    const e = await createEmployee(app, owner, keys, person(), TODAY);
    expect(e.ok).toBe(true);
    if (!e.ok) return;
    empId = e.id;
    const k = await createContract(app, owner, keys, empId, labor);
    expect(k.ok).toBe(true);
    if (!k.ok) return;
    contractId = k.id;

    const rows = await admin.query<{ t: string }>(
      `SELECT row_to_json(e)::text AS t FROM app.employee e WHERE company_id = $1
       UNION ALL SELECT row_to_json(t)::text FROM app.contract_term t WHERE company_id = $1
       UNION ALL SELECT coalesce(new_values::text, '') FROM app.audit_log
         WHERE company_id = $1 AND table_name IN ('employee', 'employment_contract', 'contract_term')`,
      [owner.companyId],
    );
    expect(rows.rows.length).toBeGreaterThan(3);
    for (const secret of [EGN_1, 'Тестово', IBAN, 'TEST0000', '1800']) {
      expect(
        rows.rows.every((r) => !r.t.includes(secret)),
        secret,
      ).toBe(true);
    }

    const d = await employee(app, owner, keys, empId);
    expect(d).toMatchObject({
      fullName: 'Иван Тестов Петров',
      personId: EGN_1,
      birthDate: '1959-12-31',
      address: 'гр. Тестово, ул. Първа 1',
      iban: IBAN,
    });
    expect(d?.contracts[0]?.terms).toEqual([
      expect.objectContaining({ validFrom: '2026-01-06', salary: '1800.00', hoursPerDay: 8 }),
    ]);
    expect(await employees(app, owner, keys)).toEqual([
      expect.objectContaining({ personIdLast4: '0001', activeContracts: 1 }),
    ]);
  });

  it('the same ЕГН cannot be entered twice in the company', async () => {
    expect(await createEmployee(app, owner, keys, person({ fullName: 'Друг' }), TODAY)).toEqual({
      ok: false,
      error: 'Служител с това ЕГН/ЛНЧ вече е въведен.',
    });
  });

  it('additional agreements are versions by date inside the contract', async () => {
    const t = (validFrom: string, salary = '2000') => ({
      validFrom,
      positionName: 'Главен счетоводител',
      positionCode: '24111002',
      salary,
      hoursPerDay: '8',
      agreementNo: 'ДС 1',
    });
    expect(await addContractTerm(app, owner, keys, contractId, t('2026-07-01'))).toEqual({
      ok: true,
    });
    expect(await addContractTerm(app, owner, keys, contractId, t('2026-07-01'))).toEqual({
      ok: false,
      error: 'Вече има условия от тази дата.',
    });
    expect(await addContractTerm(app, owner, keys, contractId, t('2025-12-31'))).toEqual({
      ok: false,
      error: 'Датата на условията е извън срока на договора.',
    });
    // Cannot end before terms already agreed.
    expect(
      await terminateContract(app, owner, contractId, '2026-06-30', 'чл. 325, ал. 1, т. 1 КТ'),
    ).toEqual({
      ok: false,
      error: 'Има условия по договора извън новия му срок.',
    });
    expect(
      await terminateContract(app, owner, contractId, '2026-11-30', 'чл. 325, ал. 1, т. 1 КТ'),
    ).toEqual({
      ok: true,
    });
    const d = await employee(app, owner, keys, empId);
    expect(d?.contracts[0]?.terms.map((x) => [x.validFrom, x.salary])).toEqual([
      ['2026-01-06', '1800.00'],
      ['2026-07-01', '2000.00'],
    ]);
    expect(d?.contracts[0]?.terminatedOn).toBe('2026-11-30');
  });

  it('civil contract: subject and sum (encrypted), no terms by date', async () => {
    const e = await createEmployee(
      app,
      owner,
      keys,
      person({ personId: EGN_2, idKind: 'lnch', iban: '', address: '' }),
      TODAY,
    );
    expect(e.ok).toBe(true);
    if (!e.ok) return;
    const k = await createContract(app, owner, keys, e.id, {
      kind: 'civil',
      number: 'ГД-1',
      signedOn: '2026-03-01',
      startDate: '2026-03-01',
      endDate: '2026-03-31',
      subject: 'Изготвяне на анализ',
      amount: '500',
    });
    expect(k.ok).toBe(true);
    if (!k.ok) return;
    expect(
      await addContractTerm(app, owner, keys, k.id, {
        validFrom: '2026-03-10',
        positionName: 'x',
        positionCode: '1234',
        salary: '1',
        hoursPerDay: '8',
        agreementNo: '',
      }),
    ).toEqual({ ok: false, error: 'Условия по дата има само трудовият договор.' });
    const d = await employee(app, owner, keys, e.id);
    expect(d).toMatchObject({ idKind: 'lnch', iban: null, address: '' });
    expect(d?.contracts[0]).toMatchObject({ kind: 'civil', amount: '500.00', terms: [] });
  });

  it('updates the employee; the input is checked first', async () => {
    expect(
      await updateEmployee(
        app,
        owner,
        keys,
        empId,
        {
          fullName: 'Иван Петров',
          birthDate: '1960-01-01',
          address: '',
          iban: '',
          isActive: false,
        },
        TODAY,
      ),
    ).toEqual({ ok: true });
    expect(await employee(app, owner, keys, empId)).toMatchObject({
      fullName: 'Иван Петров',
      birthDate: '1960-01-01',
      address: '',
      iban: null,
      isActive: false,
    });
    expect(await createEmployee(app, owner, keys, person({ personId: '123' }), TODAY)).toEqual({
      ok: false,
      error: 'ЕГН е от 10 цифри.',
    });
  });

  it('only the owner and payroll: the accountants and read-only see nothing and cannot write', async () => {
    const trz = await member('payroll');
    expect((await employees(app, trz, keys)).length).toBe(2);
    expect(
      (await createEmployee(app, trz, keys, person({ personId: '9999000003' }), TODAY)).ok,
    ).toBe(true);
    for (const role of ['chief_accountant', 'accountant', 'read_only']) {
      const m = await member(role);
      expect(await employees(app, m, keys), role).toEqual([]);
      expect(await employee(app, m, keys, empId), role).toBeNull();
      expect(
        await createEmployee(app, m, keys, person({ personId: '9999000004' }), TODAY),
        role,
      ).toEqual({ ok: false, error: 'Нямате право да променяте данните за ТРЗ.' });
      expect(await terminateContract(app, m, contractId, '2026-12-01', 'x'), role).toEqual({
        ok: false,
        error: 'Договорът е прекратен или датата е преди началото му.',
      });
    }
  });

  it('isolation: another office sees nothing; ciphertext of another company does not decrypt', async () => {
    const other = await company();
    expect(await employees(app, other, keys)).toEqual([]);
    expect(await employee(app, other, keys, empId)).toBeNull();
    // Same ЕГН is allowed in another company (the blind index is per company).
    expect((await createEmployee(app, other, keys, person(), TODAY)).ok).toBe(true);
    const egnEnc = (
      await admin.query<{ egn_enc: string }>('SELECT egn_enc FROM app.employee WHERE id = $1', [
        empId,
      ])
    ).rows[0]!.egn_enc;
    const c = await admin.connect();
    try {
      await c.query('BEGIN');
      await c.query(`SELECT set_config('app.system_actor', 'test', true)`);
      await c.query('UPDATE app.employee SET egn_enc = $2 WHERE company_id = $1', [
        other.companyId,
        egnEnc,
      ]);
      await c.query('COMMIT');
    } finally {
      c.release();
    }
    await expect(employees(app, other, keys)).rejects.toThrow(
      'The encrypted field could not be read.',
    );
  });
});
