/**
 * Bank accounts in the DATABASE (migration 20261210140000, ADR-0024): the IBAN is stored
 * only encrypted (not in the table, not in the audit log), found by its blind index,
 * unique per company; roles and isolation. Keys are random per run; IBANs fictitious.
 */
import { createHash, randomBytes, randomUUID } from 'node:crypto';
import pg from 'pg';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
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
