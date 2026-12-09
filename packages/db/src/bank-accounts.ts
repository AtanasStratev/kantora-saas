import { parseIban } from '@kantora/domain';
import { DatabaseError, type Pool } from 'pg';
import { blindIndex, decryptField, encryptField, type FieldKeys } from './field-crypto';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * The company's bank accounts (ADR-0024). The IBAN is encrypted here, before the database;
 * the context binds each value to the field and the company.
 */
export const ibanContext = (companyId: string) => `bank_account.iban:${companyId}`;

export type BankAccount = {
  id: string;
  name: string;
  bankName: string;
  iban: string;
  currency: string;
  accountId: string;
  accountLabel: string;
  isActive: boolean;
};

export async function bankAccounts(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
): Promise<BankAccount[]> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{
      id: string;
      name: string;
      bank_name: string;
      iban_enc: string;
      currency: string;
      account_id: string;
      account_label: string;
      is_active: boolean;
    }>(
      `SELECT b.id, b.name, b.bank_name, b.iban_enc, b.currency, b.account_id,
              a.code || ' ' || a.name AS account_label, b.is_active
       FROM app.bank_account b JOIN app.account a ON a.id = b.account_id
       ORDER BY b.is_active DESC, b.name`,
    );
    return r.rows.map((b) => ({
      id: b.id,
      name: b.name,
      bankName: b.bank_name,
      iban: decryptField(keys, b.iban_enc, ibanContext(tenant.companyId)),
      currency: b.currency,
      accountId: b.account_id,
      accountLabel: b.account_label,
      isActive: b.is_active,
    }));
  });
}

export type BankAccountInput = {
  name: string;
  bankName: string;
  iban: string;
  currency: string;
  accountId: string;
};

export async function createBankAccount(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  input: BankAccountInput,
): Promise<{ ok: true; id: string } | { ok: false; error: string }> {
  const iban = parseIban(input.iban);
  if (!iban.ok) return { ok: false, error: iban.error };
  const ctx = ibanContext(tenant.companyId);
  try {
    const id = await withTenant(pool, tenant, async (c) => {
      const r = await c.query<{ id: string }>(
        `INSERT INTO app.bank_account (office_id, company_id, name, bank_name, iban_enc, iban_index,
                                       iban_last4, currency, account_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          input.name.trim(),
          input.bankName.trim(),
          encryptField(keys, iban.value, ctx),
          blindIndex(keys, iban.value, ctx),
          iban.value.slice(-4),
          input.currency,
          input.accountId,
        ],
      );
      return r.rows[0]?.id ?? '';
    });
    return { ok: true, id };
  } catch (e) {
    // Messages from the database never carry the IBAN: only ciphertext and the index go in.
    if (e instanceof DatabaseError && e.code === '23505') {
      return { ok: false, error: 'Тази банкова сметка вече е въведена.' };
    }
    if (e instanceof DatabaseError && e.code === '42501') {
      return { ok: false, error: 'Нямате право да променяте банковите сметки.' };
    }
    throw e;
  }
}

/** The company's bank account with this IBAN (for statements), by the blind index. */
export async function bankAccountByIban(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  ibanText: string,
): Promise<string | null> {
  const iban = parseIban(ibanText);
  if (!iban.ok) return null;
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{ id: string }>(
      'SELECT id FROM app.bank_account WHERE iban_index = $1',
      [blindIndex(keys, iban.value, ibanContext(tenant.companyId))],
    );
    return r.rows[0]?.id ?? null;
  });
}

export async function setBankAccountActive(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
  active: boolean,
): Promise<boolean> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query('UPDATE app.bank_account SET is_active = $2 WHERE id = $1', [
      id,
      active,
    ]);
    return r.rowCount === 1;
  });
}
