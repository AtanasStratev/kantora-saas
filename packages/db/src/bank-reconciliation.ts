import { reconcileBank, type BankReconciliation } from '@kantora/domain';
import { DatabaseError, type Pool } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

/**
 * Равняване на банкова сметка с извлечението (ADR-0028). The balance of the bank's ledger
 * account on the closing date counts the fiscal year of that date with its opening lines,
 * like every report (ADR-0016). Lines not yet posted, of ANY statement of the account up to
 * that date, are in the bank but not yet in the books.
 */
export type StatementReconciliation = {
  /** Default date: the last line of the statement. */
  lastLineDate: string | null;
  closingDate: string | null;
  closingBalance: string | null;
  /** 'camt053': both balances came from the bank's file and cannot be changed. */
  format: 'table' | 'camt053';
  opening: { date: string; balance: string } | null;
  currency: string;
  accountLabel: string;
  /** Why the comparison cannot be made, if it cannot. */
  blocker: string | null;
  /** Other bank accounts that post to the same ledger account (their lines count too). */
  sharedWith: string[];
  result: BankReconciliation | null;
};

export async function statementReconciliation(
  pool: Pool,
  tenant: ReportTenant,
  statementId: string,
): Promise<StatementReconciliation | null> {
  return withTenant(pool, tenant, async (c) => {
    const s = (
      await c.query<{
        bank_account_id: string;
        account_id: string;
        label: string;
        currency: string;
        closing_date: string | null;
        closing_balance: string | null;
        format: 'table' | 'camt053';
        opening_date: string | null;
        opening_balance: string | null;
        last_date: string | null;
      }>(
        `SELECT s.bank_account_id, b.account_id, a.code || ' ' || a.name AS label, b.currency,
                to_char(s.closing_date, 'YYYY-MM-DD') AS closing_date, s.closing_balance::text,
                s.format, to_char(s.opening_date, 'YYYY-MM-DD') AS opening_date, s.opening_balance::text,
                (SELECT to_char(max(booking_date), 'YYYY-MM-DD') FROM app.bank_transaction WHERE statement_id = s.id) AS last_date
         FROM app.bank_statement s
         JOIN app.bank_account b ON b.id = s.bank_account_id
         JOIN app.account a ON a.id = b.account_id
         WHERE s.id = $1`,
        [statementId],
      )
    ).rows[0];
    if (!s) return null;
    const shared = (
      await c.query<{ name: string }>(
        `SELECT name FROM app.bank_account WHERE account_id = $1 AND id <> $2 ORDER BY name`,
        [s.account_id, s.bank_account_id],
      )
    ).rows.map((r) => r.name);
    const base = {
      lastLineDate: s.last_date,
      closingDate: s.closing_date,
      closingBalance: s.closing_balance,
      format: s.format,
      opening:
        s.opening_date && s.opening_balance !== null
          ? { date: s.opening_date, balance: s.opening_balance }
          : null,
      currency: s.currency,
      accountLabel: s.label,
      sharedWith: shared,
    };
    if (!s.closing_date || s.closing_balance === null) {
      return { ...base, blocker: null, result: null };
    }
    const year = (
      await c.query<{ fiscal_year_id: string; currency: string }>(
        `SELECT p.fiscal_year_id, y.ledger_currency::text AS currency
         FROM app.period p JOIN app.fiscal_year y ON y.id = p.fiscal_year_id
         WHERE $1::date BETWEEN p.start_date AND p.end_date`,
        [s.closing_date],
      )
    ).rows[0];
    if (!year) {
      return { ...base, blocker: 'За датата на крайното салдо фирмата няма период.', result: null };
    }
    if (year.currency !== s.currency) {
      return {
        ...base,
        blocker: `Сметката е в ${s.currency}, а книгите са в ${year.currency}: валутните сметки се равняват в следваща стъпка.`,
        result: null,
      };
    }
    const ledger =
      (
        await c.query<{ v: string }>(
          `SELECT coalesce(sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END), 0)::text AS v
         FROM app.journal_line l
         JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
         JOIN app.period p ON p.id = e.period_id AND p.fiscal_year_id = $2
         WHERE l.account_id = $1 AND (e.entry_date <= $3 OR l.is_opening)`,
          [s.account_id, year.fiscal_year_id, s.closing_date],
        )
      ).rows[0]?.v ?? '0';
    const unposted =
      (
        await c.query<{ v: string }>(
          `SELECT coalesce(sum(t.amount), 0)::text AS v
         FROM app.bank_transaction t JOIN app.bank_account b ON b.id = t.bank_account_id
         WHERE b.account_id = $1 AND t.status = 'open' AND t.booking_date <= $2`,
          [s.account_id, s.closing_date],
        )
      ).rows[0]?.v ?? '0';
    return {
      ...base,
      blocker: null,
      result: reconcileBank({ ledger, unposted, closing: s.closing_balance }),
    };
  });
}

const MONEY = /^-?\d{1,15}(\.\d{1,2})?$/;

/** The bank's closing balance of the statement, typed from it (or null to clear it). */
export async function setStatementClosing(
  pool: Pool,
  tenant: ReportTenant,
  statementId: string,
  closing: { date: string; balance: string } | null,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (closing && !MONEY.test(closing.balance)) {
    return { ok: false, error: 'Салдото е число с до 2 знака след точката.' };
  }
  try {
    const n = await withTenant(
      pool,
      tenant,
      async (c) =>
        (
          await c.query(
            `UPDATE app.bank_statement SET closing_date = $2, closing_balance = $3 WHERE id = $1`,
            [statementId, closing?.date ?? null, closing?.balance ?? null],
          )
        ).rowCount,
    );
    return n ? { ok: true } : { ok: false, error: 'Нямате право да променяте извлечението.' };
  } catch (err) {
    if (err instanceof DatabaseError && err.code === '42501') {
      return { ok: false, error: 'Нямате право да променяте извлечението.' };
    }
    if (err instanceof DatabaseError && err.code === '23514') {
      return { ok: false, error: err.message };
    }
    if (err instanceof DatabaseError && ['22007', '22008', '22003'].includes(err.code ?? '')) {
      return { ok: false, error: 'Невалидна дата или сума.' };
    }
    throw err;
  }
}
