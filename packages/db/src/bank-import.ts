import { transactionKey, type StatementMapping, type StatementRow } from '@kantora/domain';
import { DatabaseError, type Pool } from 'pg';
import { blindIndex, decryptField, encryptField, type FieldKeys } from './field-crypto';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Bank statement import (ADR-0026). The preview and the import run the same code in one
 * transaction; the preview rolls it back. A file with any bad line is refused as a whole;
 * lines already imported for the account are skipped and listed.
 */
export const counterpartyIbanContext = (companyId: string) =>
  `bank_transaction.counterparty_iban:${companyId}`;
const keyContext = (bankAccountId: string) => `bank_transaction.key:${bankAccountId}`;

export async function loadImportProfile(
  pool: Pool,
  tenant: ReportTenant,
  bankAccountId: string,
): Promise<StatementMapping | null> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{ mapping: StatementMapping }>(
      'SELECT mapping FROM app.bank_import_profile WHERE bank_account_id = $1',
      [bankAccountId],
    );
    return r.rows[0]?.mapping ?? null;
  });
}

export type StatementImportResult = {
  committed: boolean;
  statementId: string | null;
  imported: StatementRow[];
  duplicates: StatementRow[];
  problems: { row: number; message: string }[];
};

class Preview extends Error {
  constructor(readonly result: StatementImportResult) {
    super('preview');
  }
}

export async function importStatement(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  input: {
    bankAccountId: string;
    fileName: string;
    sha256: string;
    rows: readonly StatementRow[];
    /** The column mapping of a CSV/Excel file, remembered for the account; null for CAMT.053. */
    mapping: StatementMapping | null;
    commit: boolean;
    /** CAMT.053 carries the bank's balances (ADR-0029); a table does not. */
    format?: 'table' | 'camt053';
    opening?: { date: string; amount: string } | null;
    closing?: { date: string; amount: string } | null;
  },
): Promise<StatementImportResult> {
  const result: StatementImportResult = {
    committed: false,
    statementId: null,
    imported: [],
    duplicates: [],
    problems: [],
  };
  try {
    return await withTenant(pool, tenant, async (c) => {
      const acc = (
        await c.query<{ is_active: boolean }>(
          'SELECT is_active FROM app.bank_account WHERE id = $1',
          [input.bankAccountId],
        )
      ).rows[0];
      if (!acc) return { ...result, problems: [{ row: 0, message: 'Изберете банкова сметка.' }] };
      if (!acc.is_active)
        return { ...result, problems: [{ row: 0, message: 'Банковата сметка е неактивна.' }] };
      const same = await c.query(
        'SELECT 1 FROM app.bank_statement WHERE bank_account_id = $1 AND file_sha256 = $2',
        [input.bankAccountId, input.sha256],
      );
      if (same.rowCount)
        return {
          ...result,
          problems: [{ row: 0, message: 'Този файл вече е внесен за сметката.' }],
        };

      const st = await c.query<{ id: string }>(
        `INSERT INTO app.bank_statement (office_id, company_id, bank_account_id, file_name, file_sha256, imported_by,
                                         format, opening_date, opening_balance, closing_date, closing_balance)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11) RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          input.bankAccountId,
          input.fileName.slice(0, 255),
          input.sha256,
          tenant.userId,
          input.format ?? 'table',
          input.opening?.date ?? null,
          input.opening?.amount ?? null,
          input.closing?.date ?? null,
          input.closing?.amount ?? null,
        ],
      );
      const statementId = st.rows[0]?.id ?? null;
      // The same payment twice in one file (same date, amount, party, no bank reference) is
      // two payments: the second gets its own key. Importing the file again finds both.
      const occurrences = new Map<string, number>();
      let line = 0;
      for (const r of input.rows) {
        const base = transactionKey(r);
        // A bank reference names one transaction: repeated, it is the same one.
        const n = r.reference ? 1 : (occurrences.get(base) ?? 0) + 1;
        occurrences.set(base, n);
        const key = blindIndex(
          keys,
          n === 1 ? base : `${base}|#${n}`,
          keyContext(input.bankAccountId),
        );
        const exists = (
          await c.query(
            'SELECT 1 FROM app.bank_transaction WHERE bank_account_id = $1 AND dedupe_key = $2',
            [input.bankAccountId, key],
          )
        ).rowCount;
        if (exists) {
          result.duplicates.push(r);
          continue;
        }
        const ctx = counterpartyIbanContext(tenant.companyId);
        await c.query('SAVEPOINT line');
        try {
          await c.query(
            `INSERT INTO app.bank_transaction (office_id, company_id, statement_id, bank_account_id, line_no, booking_date,
                                               amount, counterparty_name, counterparty_iban_enc, counterparty_iban_index,
                                               description, reference, dedupe_key)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
            [
              tenant.officeId,
              tenant.companyId,
              statementId,
              input.bankAccountId,
              ++line,
              r.date,
              r.amount,
              r.counterparty,
              r.counterpartyIban ? encryptField(keys, r.counterpartyIban, ctx) : null,
              r.counterpartyIban ? blindIndex(keys, r.counterpartyIban, ctx) : null,
              r.description,
              r.reference,
              key,
            ],
          );
          await c.query('RELEASE SAVEPOINT line');
          result.imported.push(r);
        } catch (e) {
          await c.query('ROLLBACK TO SAVEPOINT line');
          if (e instanceof DatabaseError && e.code === '23514') {
            result.problems.push({ row: r.row, message: e.message });
            continue;
          }
          throw e;
        }
      }
      if (result.imported.length === 0 && result.problems.length === 0) {
        result.problems.push({ row: 0, message: 'Във файла няма нови редове.' });
      }
      const ok = result.problems.length === 0;
      if (!input.commit || !ok)
        throw new Preview({ ...result, committed: false, statementId: null });
      if (input.mapping)
        await c.query(
          `INSERT INTO app.bank_import_profile (office_id, company_id, bank_account_id, mapping)
         VALUES ($1, $2, $3, $4)
         ON CONFLICT (bank_account_id) DO UPDATE SET mapping = EXCLUDED.mapping, updated_at = now()`,
          [tenant.officeId, tenant.companyId, input.bankAccountId, JSON.stringify(input.mapping)],
        );
      return { ...result, committed: true, statementId };
    });
  } catch (e) {
    if (e instanceof Preview) return e.result;
    if (e instanceof DatabaseError && e.code === '42501') {
      return { ...result, problems: [{ row: 0, message: 'Нямате право да внасяте извлечения.' }] };
    }
    throw e;
  }
}

export type StatementSummary = {
  id: string;
  fileName: string;
  importedAt: string;
  lines: number;
  posted: number;
  from: string | null;
  to: string | null;
  total: string;
};

export async function bankStatements(
  pool: Pool,
  tenant: ReportTenant,
  bankAccountId: string,
): Promise<StatementSummary[]> {
  return withTenant(pool, tenant, async (c) =>
    (
      await c.query<{
        id: string;
        file_name: string;
        imported_at: string;
        lines: number;
        posted: number;
        from_date: string | null;
        to_date: string | null;
        total: string;
      }>(
        `SELECT s.id, s.file_name, to_char(s.imported_at AT TIME ZONE 'Europe/Sofia', 'YYYY-MM-DD"T"HH24:MI') AS imported_at,
                count(t.id)::int AS lines, count(t.id) FILTER (WHERE t.status = 'posted')::int AS posted,
                to_char(min(t.booking_date), 'YYYY-MM-DD') AS from_date, to_char(max(t.booking_date), 'YYYY-MM-DD') AS to_date,
                coalesce(sum(t.amount), 0)::text AS total
         FROM app.bank_statement s LEFT JOIN app.bank_transaction t ON t.statement_id = s.id
         WHERE s.bank_account_id = $1
         GROUP BY s.id ORDER BY s.imported_at DESC`,
        [bankAccountId],
      )
    ).rows.map((s) => ({
      id: s.id,
      fileName: s.file_name,
      importedAt: s.imported_at,
      lines: s.lines,
      posted: s.posted,
      from: s.from_date,
      to: s.to_date,
      total: s.total,
    })),
  );
}

export type BankLine = {
  id: string;
  lineNo: number;
  date: string;
  amount: string;
  counterparty: string;
  counterpartyIban: string | null;
  description: string;
  reference: string;
  status: 'open' | 'posted';
};

export async function statementLines(
  pool: Pool,
  tenant: ReportTenant,
  keys: FieldKeys,
  statementId: string,
): Promise<BankLine[]> {
  return withTenant(pool, tenant, async (c) =>
    (
      await c.query<{
        id: string;
        line_no: number;
        date: string;
        amount: string;
        counterparty_name: string;
        iban_enc: string | null;
        description: string;
        reference: string;
        status: 'open' | 'posted';
      }>(
        `SELECT id, line_no, to_char(booking_date, 'YYYY-MM-DD') AS date, amount::text, counterparty_name,
                counterparty_iban_enc AS iban_enc, description, reference, status
         FROM app.bank_transaction WHERE statement_id = $1 ORDER BY line_no`,
        [statementId],
      )
    ).rows.map((t) => ({
      id: t.id,
      lineNo: t.line_no,
      date: t.date,
      amount: t.amount,
      counterparty: t.counterparty_name,
      counterpartyIban: t.iban_enc
        ? decryptField(keys, t.iban_enc, counterpartyIbanContext(tenant.companyId))
        : null,
      description: t.description,
      reference: t.reference,
      status: t.status,
    })),
  );
}

/** Removes a wrongly imported statement; refused once any of its lines is posted. */
export async function deleteStatement(
  pool: Pool,
  tenant: ReportTenant,
  statementId: string,
): Promise<{ ok: true } | { ok: false; error: string }> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const r = await c.query('DELETE FROM app.bank_statement WHERE id = $1', [statementId]);
      return r.rowCount === 1
        ? { ok: true as const }
        : { ok: false as const, error: 'Извлечението не е намерено.' };
    });
  } catch (e) {
    if (e instanceof DatabaseError && ['23514', '42501'].includes(e.code ?? '')) {
      return {
        ok: false,
        error: e.code === '42501' ? 'Нямате право да изтривате извлечения.' : e.message,
      };
    }
    throw e;
  }
}
