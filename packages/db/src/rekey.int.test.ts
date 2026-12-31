/**
 * A new key for the encrypted fields (ADR-0078): every value is written anew, also in an approved
 * payroll; what people see stays the same; duplicates are found with the new index key; the audit
 * log is whole and says what was done. Keys are random per run; all identifiers fictitious.
 */
import type { StatementMapping, StatementRow } from '@kantora/domain';
import { randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { bankAccountByIban, bankAccounts, createBankAccount } from './bank-accounts';
import { bankStatements, importStatement, statementLines } from './bank-import';
import { addCivilPayment } from './civil-payments';
import { createContract, createEmployee, employee } from './employees';
import { FieldCryptoError, parseFieldKeys } from './field-crypto';
import { savePayrollSetting } from './payroll-preview';
import { approvePayrollRun, calculatePayrollRun, payrollRun } from './payroll-runs';
import { ENCRYPTED_FIELDS, rekey } from './rekey';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const key = () => randomBytes(32).toString('base64');
const [K1, K2, I1, I2] = [key(), key(), key(), key()];
const before = parseFieldKeys(`v1:${K1}`, 'v1', I1);
const both = parseFieldKeys(`v1:${K1},v2:${K2}`, 'v2', I1);
const after = parseFieldKeys(`v2:${K2}`, 'v2', I2);

const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};
const IBAN = iban('TEST00000000000051');
const IBAN_CP = iban('TEST00000000000052');
const EGN = '9999000051';
const TODAY = '2026-12-18';
const mapping: StatementMapping = {
  headerRows: 1,
  date: 0,
  amount: 1,
  debit: null,
  credit: null,
  counterparty: 2,
  counterpartyIban: 3,
  description: 4,
  reference: 5,
};
const line = (n: number, over: Partial<StatementRow> = {}): StatementRow => ({
  row: n + 1,
  date: `${new Date().getFullYear()}-03-0${n}`,
  amount: '100.00',
  counterparty: 'Клиент ООД',
  counterpartyIban: IBAN_CP,
  description: 'Плащане',
  reference: '',
  ...over,
});
// A reference; the same payment twice without one; a row without an IBAN.
const LINES = [
  line(1, { reference: 'REF1' }),
  line(2),
  line(2, { row: 4 }),
  line(3, { row: 5, counterpartyIban: null }),
];

let t: TenantContext & { companyId: string };
let account = '';
let person = '';
let run = '';

const ok = <T extends { ok: boolean }>(r: T): Extract<T, { ok: true }> => {
  if (!r.ok) throw new Error(JSON.stringify(r));
  return r as Extract<T, { ok: true }>;
};
const importLines = (keys: typeof before, sha: string) =>
  importStatement(app, t, keys, {
    bankAccountId: account,
    fileName: `${sha}.csv`,
    sha256: sha.padEnd(64, '0'),
    rows: LINES,
    mapping,
    commit: true,
  });
const seen = async (keys: typeof before) => ({
  accounts: await bankAccounts(app, t, keys),
  lines: await statementLines(app, t, keys, (await bankStatements(app, t, account))[0]!.id),
  person: await employee(app, t, keys, person),
  run: await payrollRun(app, t, keys, run),
});
const raw = async () =>
  (
    await admin.query<{ v: string }>(
      ENCRYPTED_FIELDS.map(
        (f) => `SELECT ${f.column} AS v FROM app.${f.table} WHERE company_id = '${t.companyId}'
                AND ${f.column} IS NOT NULL`,
      ).join(' UNION ALL '),
    )
  ).rows.map((r) => r.v);

beforeAll(async () => {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const one = async (c: pg.PoolClient, q: string) => (await c.query<{ id: string }>(q)).rows[0]!.id;
  const officeId = await withUser(app, userId, (c) =>
    one(c, `SELECT app.register_office('Ключове') AS id`),
  );
  const companyId = await withTenant(app, { userId, officeId }, (c) =>
    one(c, `SELECT app.create_company('Ключове ООД') AS id`),
  );
  t = { userId, officeId, companyId };
  const accountId = await withTenant(app, t, async (c) => {
    for (;;) {
      const y = await c.query<{ max: number }>('SELECT max(year) AS max FROM app.fiscal_year');
      if (y.rows[0]!.max >= Math.max(2026, new Date().getFullYear())) break;
      await c.query('SELECT app.add_fiscal_year($1)', [y.rows[0]!.max + 1]);
    }
    return one(
      c,
      `INSERT INTO app.account (office_id, company_id, code, name)
       VALUES ('${officeId}', '${companyId}', '503', 'Разплащателна сметка') RETURNING id`,
    );
  });
  account = ok(
    await createBankAccount(app, t, before, {
      name: 'Р',
      bankName: 'Тест банка',
      iban: IBAN,
      currency: 'EUR',
      accountId,
    }),
  ).id;
  expect((await importLines(before, 'aa')).imported.length).toBe(4);
  person = ok(
    await createEmployee(
      app,
      t,
      before,
      {
        fullName: 'Анна Ключова',
        idKind: 'egn',
        personId: EGN,
        birthDate: '1985-03-01',
        address: 'гр. Тестово',
        iban: IBAN_CP,
      },
      TODAY,
    ),
  ).id;
  ok(
    await createContract(app, t, before, person, {
      kind: 'labor',
      number: '1/2026',
      signedOn: '2026-01-05',
      startDate: '2026-01-06',
      endDate: null,
      term: { positionName: 'С', positionCode: '24111001', salary: '2000', hoursPerDay: '8' },
    }),
  );
  const civil = ok(
    await createContract(app, t, before, person, {
      kind: 'civil',
      number: 'ГД-1',
      signedOn: '2026-03-02',
      startDate: '2026-03-02',
      endDate: '2026-03-31',
      subject: 'Анализ',
      amount: '1000',
    }),
  );
  ok(
    await addCivilPayment(app, t, before, civil.id, {
      paidOn: '2026-03-31',
      amount: '1000',
      insuredElsewhere: true,
      otherInsurableIncome: '500',
      selfInsuredDeclared: false,
      withholdQ4: false,
      documentNo: '',
    }),
  );
  await savePayrollSetting(app, t, { activityRow: '70', kidDivision: '69' });
  run = ok(await calculatePayrollRun(app, t, before, 2026, 3, '')).id;
  ok(await approvePayrollRun(app, t, before, run));
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

describe('a new key for the encrypted fields (ADR-0078)', () => {
  it('knows every encrypted column of the database', async () => {
    const { rows } = await admin.query<{ c: string }>(
      `SELECT table_name || '.' || column_name AS c FROM information_schema.columns
       WHERE table_schema = 'app' AND column_name LIKE '%\\_enc' ORDER BY 1`,
    );
    expect(ENCRYPTED_FIELDS.map((f) => `${f.table}.${f.column}`).sort()).toEqual(
      rows.map((r) => r.c).sort(),
    );
  });

  it('a key that is missing stops the work and leaves the table as it was', async () => {
    const values = await raw();
    const wrong = parseFieldKeys(`v1:${key()},v2:${K2}`, 'v2', I1);
    await expect(rekey(admin, wrong, { officeId: t.officeId })).rejects.toThrow(FieldCryptoError);
    expect(await raw()).toEqual(values);
    const off = await admin.query(
      `SELECT 1 FROM pg_trigger WHERE tgenabled = 'D' AND NOT tgisinternal AND tgrelid::regclass::text LIKE 'app.%'`,
    );
    expect(off.rowCount).toBe(0);
  });

  it('writes everything with the new key; what people see is the same', async () => {
    const was = await seen(before);
    const count = (await raw()).length;
    expect(count).toBeGreaterThan(10);
    const r = await rekey(admin, both, { officeId: t.officeId });
    expect(r.unknownDuplicates).toBe(0);
    const now = await raw();
    expect(now.length).toBe(count);
    expect(now.every((v) => v.startsWith('v2.'))).toBe(true);
    const newKeyOnly = parseFieldKeys(`v2:${K2}`, 'v2', I1);
    expect(await seen(newKeyOnly)).toEqual(was);
    // A second time there is nothing left to do.
    expect((await rekey(admin, both, { officeId: t.officeId })).tables).toEqual({});
  });

  it('a new index key: found by IBAN and ЕГН, and a second import is still noticed', async () => {
    const was = await seen(parseFieldKeys(`v2:${K2}`, 'v2', I1));
    const opts = { officeId: t.officeId, previousIndexKey: Buffer.from(I1, 'base64') };
    expect((await rekey(admin, after, opts)).unknownDuplicates).toBe(0);
    expect(await seen(after)).toEqual(was);
    expect(await bankAccountByIban(app, t, after, IBAN)).toBe(account);
    const again = await importLines(after, 'bb');
    expect([again.committed, again.duplicates.length]).toEqual([false, 4]);
    const twin = await createEmployee(
      app,
      t,
      after,
      {
        fullName: 'Друга',
        idKind: 'egn',
        personId: EGN,
        birthDate: '1985-03-01',
        address: '',
        iban: '',
      },
      TODAY,
    );
    expect(twin.ok).toBe(false);
    // Continued after a stop: what is done already stays.
    expect((await rekey(admin, after, opts)).tables).toMatchObject({ bank_transaction: 0 });
  });

  it('the audit log is whole and says what was done, without a value', async () => {
    const { rows } = await admin.query<{ result: string }>(
      'SELECT result FROM app.check_audit_chain($1)',
      [t.officeId],
    );
    expect(rows[0]?.result).toBe('ok');
    const said = await admin.query<{ table_name: string; new_values: unknown }>(
      `SELECT table_name, new_values FROM app.audit_log
       WHERE office_id = $1 AND actor = 'system:rekey' ORDER BY id`,
      [t.officeId],
    );
    expect(said.rows.find((r) => r.table_name === 'employee')?.new_values).toEqual({
      key_version: 'v2',
      rewritten_rows: 1,
    });
  });
});
