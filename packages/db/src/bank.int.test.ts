/**
 * Bank accounts in the DATABASE (migration 20261210140000, ADR-0024): the IBAN is stored
 * only encrypted (not in the table, not in the audit log), found by its blind index,
 * unique per company; roles and isolation. Keys are random per run; IBANs fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { StatementMapping, StatementRow } from '@kantora/domain';
import {
  bankStatements,
  deleteStatement,
  importStatement,
  loadImportProfile,
  statementLines,
} from './bank-import';
import {
  bankAccountByIban,
  bankAccounts,
  createBankAccount,
  setBankAccountActive,
} from './bank-accounts';
import { parseFieldKeys } from './field-crypto';
import { withTenant, withUser, type TenantContext } from './tenant';

const admin = new pg.Pool({ connectionString: process.env.DATABASE_URL });
const app = new pg.Pool({ connectionString: process.env.APP_DATABASE_URL });
const key = () => randomBytes(32).toString('base64');
const keys = parseFieldKeys(`v1:${key()}`, 'v1', key());

// Fictitious IBANs with valid check digits (ISO 13616 rule).
const iban = (bban: string) => {
  let r = 0;
  for (const ch of `${bban}BG00`) {
    const n = ch >= 'A' ? String(ch.charCodeAt(0) - 55) : ch;
    for (const d of n) r = (r * 10 + Number(d)) % 97;
  }
  return `BG${String(98 - r).padStart(2, '0')}${bban}`;
};
const IBAN_1 = iban('TEST00000000000001');
const IBAN_2 = iban('TEST00000000000002');
const IBAN_3 = iban('TEST00000000000003');
const IBAN_CP = iban('TEST00000000000099');

type Ctx = TenantContext & { companyId: string };
let owner: Ctx;
let account503: string;

async function company(): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
  const officeId = await withUser(
    app,
    userId,
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.register_office('Банка') AS id`)).rows[0]!.id,
  );
  const companyId = await withTenant(
    app,
    { userId, officeId },
    async (c) =>
      (await c.query<{ id: string }>(`SELECT app.create_company('Банка ООД') AS id`)).rows[0]!.id,
  );
  return { userId, officeId, companyId };
}

async function member(role: string): Promise<Ctx> {
  const userId = randomUUID();
  await admin.query(
    'INSERT INTO auth."user" (id, name, email, "emailVerified") VALUES ($1, $2, $3, true)',
    [userId, 'Т', `${userId}@test.local`],
  );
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
  account503 = await withTenant(
    app,
    owner,
    async (c) =>
      (
        await c.query<{ id: string }>(
          `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, '503', 'Разплащателна сметка') RETURNING id`,
          [owner.officeId, owner.companyId],
        )
      ).rows[0]!.id,
  );
});
afterAll(async () => {
  await Promise.all([admin.end(), app.end()]);
});

const input = (over: Partial<Parameters<typeof createBankAccount>[3]> = {}) => ({
  name: 'Разплащателна',
  bankName: 'Тест банка',
  iban: IBAN_1.replace(/(.{4})/g, '$1 ').toLowerCase(),
  currency: 'EUR',
  accountId: account503,
  ...over,
});

describe('bank accounts (ADR-0024)', () => {
  it('stores the IBAN only encrypted: not in the table and not in the audit log', async () => {
    const r = await createBankAccount(app, owner, keys, input());
    expect(r.ok).toBe(true);
    const row = (
      await admin.query<{ iban_enc: string; iban_last4: string }>(
        'SELECT iban_enc, iban_last4 FROM app.bank_account WHERE company_id = $1',
        [owner.companyId],
      )
    ).rows[0]!;
    expect(row.iban_enc.startsWith('v1.')).toBe(true);
    expect(row.iban_enc).not.toContain('TEST');
    expect(row.iban_last4).toBe('0001');
    const audit = await admin.query<{ t: string }>(
      `SELECT coalesce(new_values::text, '') AS t FROM app.audit_log
       WHERE table_name = 'bank_account' AND company_id = $1`,
      [owner.companyId],
    );
    expect(audit.rows.length).toBeGreaterThan(0);
    expect(audit.rows.every((a) => !a.t.includes(IBAN_1) && !a.t.includes('TEST000'))).toBe(true);
    expect((await bankAccounts(app, owner, keys)).map((b) => [b.iban, b.accountLabel])).toEqual([
      [IBAN_1, '503 Разплащателна сметка'],
    ]);
  });

  it('a wrong IBAN and the same IBAN twice are refused; found by the blind index', async () => {
    expect(
      await createBankAccount(app, owner, keys, input({ iban: 'BG00TEST00000000000001' })),
    ).toEqual({
      ok: false,
      error: 'Грешна контролна сума на IBAN.',
    });
    expect(await createBankAccount(app, owner, keys, input())).toEqual({
      ok: false,
      error: 'Тази банкова сметка вече е въведена.',
    });
    const id = (await bankAccounts(app, owner, keys))[0]!.id;
    expect(await bankAccountByIban(app, owner, keys, IBAN_1)).toBe(id);
    expect(await bankAccountByIban(app, owner, keys, IBAN_2)).toBeNull();
    expect(await setBankAccountActive(app, owner, id, false)).toBe(true);
  });

  it('a value copied to another company does not decrypt there', async () => {
    const other = await company();
    const acc = await withTenant(
      app,
      other,
      async (c) =>
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.account (office_id, company_id, code, name) VALUES ($1, $2, '503', 'Р') RETURNING id`,
            [other.officeId, other.companyId],
          )
        ).rows[0]!.id,
    );
    const stolen = (
      await admin.query<{ iban_enc: string }>(
        'SELECT iban_enc FROM app.bank_account WHERE company_id = $1',
        [owner.companyId],
      )
    ).rows[0]!.iban_enc;
    expect(
      (await createBankAccount(app, other, keys, input({ iban: IBAN_2, accountId: acc }))).ok,
    ).toBe(true);
    await admin.query(`SELECT set_config('app.system_actor', 'test-bank', false)`);
    await admin.query('UPDATE app.bank_account SET iban_enc = $2 WHERE company_id = $1', [
      other.companyId,
      stolen,
    ]);
    await expect(bankAccounts(app, other, keys)).rejects.toThrow(/could not be read/);
    // The other office never sees the first company's accounts.
    expect(
      await withTenant(
        app,
        { ...other, companyId: owner.companyId },
        async (c) => (await c.query('SELECT 1 FROM app.bank_account')).rowCount,
      ),
    ).toBe(0);
  });

  it('only the owner and the chief accountant change accounts; payroll sees none', async () => {
    const acc = await member('accountant');
    expect(await createBankAccount(app, acc, keys, input({ iban: IBAN_2 }))).toEqual({
      ok: false,
      error: 'Нямате право да променяте банковите сметки.',
    });
    expect((await bankAccounts(app, acc, keys)).length).toBe(1);
    expect((await bankAccounts(app, await member('payroll'), keys)).length).toBe(0);
  });
});

describe('bank statement import (ADR-0026)', () => {
  const YEAR = new Date().getFullYear();
  const day = (m: number, d: number) =>
    `${YEAR}-${String(m).padStart(2, '0')}-${String(d).padStart(2, '0')}`;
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
  const row = (n: number, over: Partial<StatementRow> = {}): StatementRow => ({
    row: n + 1,
    date: day(3, n),
    amount: n % 2 ? '100.00' : '-40.00',
    counterparty: 'Клиент ООД',
    counterpartyIban: IBAN_CP,
    description: `Плащане ${n}`,
    reference: `REF${n}`,
    ...over,
  });
  let account = '';
  const run = (rows: StatementRow[], sha: string, commit: boolean, ctx: Ctx = owner) =>
    importStatement(app, ctx, keys, {
      bankAccountId: account,
      fileName: `${sha.slice(0, 6)}.csv`,
      sha256: sha.padEnd(64, '0'),
      rows,
      mapping,
      commit,
    });

  beforeAll(async () => {
    const r = await createBankAccount(
      app,
      owner,
      keys,
      input({ name: 'Извлечения', iban: IBAN_3 }),
    );
    if (!r.ok) throw new Error(r.error);
    account = r.id;
  });

  it('the preview writes nothing; the import stores lines with the IBAN encrypted and keeps the mapping', async () => {
    const preview = await run([row(1), row(2)], 'aa', false);
    expect([preview.committed, preview.imported.length, preview.problems]).toEqual([false, 2, []]);
    expect((await bankStatements(app, owner, account)).length).toBe(0);
    const done = await run([row(1), row(2)], 'aa', true);
    expect(done.committed).toBe(true);
    const [st] = await bankStatements(app, owner, account);
    expect([st!.lines, st!.total, st!.from]).toEqual([2, '60.00', day(3, 1)]);
    const lines = await statementLines(app, owner, keys, st!.id);
    expect(lines.map((l) => [l.amount, l.counterpartyIban])).toEqual([
      ['100.00', IBAN_CP],
      ['-40.00', IBAN_CP],
    ]);
    const raw = await admin.query<{ t: string }>(
      `SELECT row_to_json(t)::text AS t FROM app.bank_transaction t WHERE bank_account_id = $1`,
      [account],
    );
    expect(raw.rows.every((x) => !x.t.includes(IBAN_CP))).toBe(true);
    expect(await loadImportProfile(app, owner, account)).toEqual(mapping);
  });

  it('the same file twice is refused; an overlapping file imports only the new lines', async () => {
    expect((await run([row(1)], 'aa', true)).problems).toEqual([
      { row: 0, message: 'Този файл вече е внесен за сметката.' },
    ]);
    const r = await run([row(2), row(3)], 'bb', true);
    expect([
      r.committed,
      r.imported.map((x) => x.reference),
      r.duplicates.map((x) => x.reference),
    ]).toEqual([true, ['REF3'], ['REF2']]);
    expect((await run([row(3)], 'cc', true)).problems).toEqual([
      { row: 0, message: 'Във файла няма нови редове.' },
    ]);
  });

  it('a line in a locked period refuses the whole file', async () => {
    const p4 = await withTenant(
      app,
      owner,
      async (c) =>
        (await c.query<{ id: string }>('SELECT id FROM app.period WHERE month = 4')).rows[0]!.id,
    );
    await withTenant(app, owner, (c) =>
      c.query('UPDATE app.period SET locked_at = now(), locked_by = $2 WHERE id = $1', [
        p4,
        owner.userId,
      ]),
    );
    try {
      const r = await run([row(5), row(6, { date: day(4, 6) })], 'dd', true);
      expect(r.committed).toBe(false);
      expect(r.problems).toEqual([{ row: 7, message: expect.stringMatching(/е заключен/) }]);
      expect((await bankStatements(app, owner, account)).length).toBe(2);
    } finally {
      await withTenant(app, owner, (c) =>
        c.query('UPDATE app.period SET locked_at = NULL, locked_by = NULL WHERE id = $1', [p4]),
      );
    }
  });

  it('lines never change; a statement is removed while none of its lines is posted; roles', async () => {
    await expect(
      withTenant(app, owner, (c) =>
        c.query(`UPDATE app.bank_transaction SET amount = 1 WHERE bank_account_id = $1`, [account]),
      ),
    ).rejects.toThrow(/не се променя/);
    const ro = await run([row(9)], 'ee', true, await member('read_only'));
    expect(ro.committed).toBe(false);
    const [last] = await bankStatements(app, owner, account);
    expect(await deleteStatement(app, owner, last!.id)).toEqual({ ok: true });
    expect((await bankStatements(app, owner, account)).length).toBe(1);
  });

  it('two equal payments without a bank reference in one file are both imported, once', async () => {
    const twin = row(25, { reference: '', description: 'Такса' });
    const r = await run([twin, { ...twin, row: 27 }], 'f1', true);
    expect([r.committed, r.imported.length, r.duplicates.length]).toEqual([true, 2, 0]);
    // The same file under another name: both are found as already imported.
    const again = await run([twin, { ...twin, row: 27 }, row(26, { reference: '' })], 'f2', true);
    expect([again.imported.length, again.duplicates.length]).toEqual([1, 2]);
  });
});
