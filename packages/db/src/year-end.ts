/**
 * Годишно приключване (Phase 6, steps 2–3, ADR-0038): the next fiscal year and the closing
 * of the revenue and expense accounts to the result account.
 */
import { closingEntry, lineQuantity, type ClosingEntry } from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

class Refused extends Error {}

type Key = {
  accountId: string;
  code: string;
  name: string;
  counterpartyId: string | null;
  counterpartyName: string | null;
  documentNumber: string | null;
  documentDate: string | null;
  costObjectId: string | null;
  /** Signed, in the unit of the account (ADR-0066). */
  quantity: string;
};

export type ClosingAccount = {
  id: string;
  code: string;
  name: string;
  closes: boolean;
  /** Debit minus credit in the year. */
  balance: string;
};

export type YearEndState = {
  year: { id: string; year: number; endDate: string; currency: string };
  /** Is the year after this one open in the system? */
  nextYear: number;
  nextYearExists: boolean;
  december: { id: string; locked: boolean };
  /** Accounts with a balance in the year, and every marked account. */
  accounts: ClosingAccount[];
  preview: ClosingEntry<Key>;
  drafts: number;
  close: {
    id: string;
    entryId: string;
    number: number;
    resultAccountId: string;
    resultAccount: string;
    /** Marked accounts have balances again (entries after the close, or new marks). */
    stale: boolean;
  } | null;
  /** The result account of the last close of any year: the default. */
  lastResultAccountId: string | null;
};

async function readState(c: PoolClient, periodId: string): Promise<YearEndState | null> {
  const fy = (
    await c.query<{ id: string; year: number; end_date: string; currency: string }>(
      `SELECT fy.id, fy.year, fy.end_date::text, fy.ledger_currency::text AS currency
       FROM app.period p JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id WHERE p.id = $1`,
      [periodId],
    )
  ).rows[0];
  if (!fy) return null;
  const next = await c.query('SELECT 1 FROM app.fiscal_year WHERE year = $1', [fy.year + 1]);
  const dec = (
    await c.query<{ id: string; locked: boolean }>(
      `SELECT id, locked_at IS NOT NULL AS locked FROM app.period
       WHERE fiscal_year_id = $1 AND month = 12`,
      [fy.id],
    )
  ).rows[0];
  if (!dec) return null;
  const accounts = (
    await c.query<{ id: string; code: string; name: string; closes: boolean; balance: string }>(
      `SELECT a.id, a.code, a.name, a.closes_at_year_end AS closes,
              coalesce(b.balance, 0)::text AS balance
       FROM app.account a
       LEFT JOIN (SELECT l.account_id, sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END) AS balance
                    FROM app.journal_line l
                    JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
                    JOIN app.period p ON p.id = e.period_id AND p.fiscal_year_id = $1
                   GROUP BY l.account_id) b ON b.account_id = a.id
       WHERE a.closes_at_year_end OR coalesce(b.balance, 0) <> 0`,
      [fy.id],
    )
  ).rows
    .map((r) => ({ ...r, balance: new Decimal(r.balance).toFixed(2) }))
    .sort((x, y) => x.code.localeCompare(y.code, 'bg', { numeric: true }));
  const positions = (
    await c.query<{
      account_id: string;
      code: string;
      name: string;
      counterparty_id: string | null;
      counterparty_name: string | null;
      document_number: string | null;
      document_date: string | null;
      cost_object_id: string | null;
      balance: string;
      qty: string;
    }>(
      `SELECT a.id AS account_id, a.code, a.name, l.counterparty_id, cp.name AS counterparty_name,
              l.document_number, min(l.document_date)::text AS document_date, l.cost_object_id,
              sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END)::text AS balance,
              coalesce(sum(CASE l.side WHEN 'D' THEN l.quantity ELSE -l.quantity END), 0)::text AS qty
       FROM app.journal_line l
       JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
       JOIN app.period p ON p.id = e.period_id AND p.fiscal_year_id = $1
       JOIN app.account a ON a.id = l.account_id AND a.closes_at_year_end
       LEFT JOIN app.counterparty cp ON cp.id = l.counterparty_id
       GROUP BY a.id, a.code, a.name, l.counterparty_id, cp.name, l.document_number, l.cost_object_id`,
      [fy.id],
    )
  ).rows.sort(
    (x, y) =>
      x.code.localeCompare(y.code, 'bg', { numeric: true }) ||
      (x.counterparty_name ?? '').localeCompare(y.counterparty_name ?? '', 'bg') ||
      (x.document_number ?? '').localeCompare(y.document_number ?? ''),
  );
  const preview = closingEntry(
    positions.map((p) => ({
      key: {
        accountId: p.account_id,
        code: p.code,
        name: p.name,
        counterpartyId: p.counterparty_id,
        counterpartyName: p.counterparty_name,
        documentNumber: p.document_number,
        documentDate: p.document_date,
        costObjectId: p.cost_object_id,
        quantity: p.qty,
      },
      balance: p.balance,
    })),
  );
  const drafts = (
    await c.query<{ n: number }>(
      `SELECT count(*)::int AS n FROM app.journal_entry e JOIN app.period p ON p.id = e.period_id
       WHERE p.fiscal_year_id = $1 AND e.status = 'draft'`,
      [fy.id],
    )
  ).rows[0]?.n;
  const live = (
    await c.query<{
      id: string;
      entry_id: string;
      number: number;
      result_account_id: string;
      result_account: string;
    }>(
      `SELECT y.id, y.entry_id, e.number, y.result_account_id, a.code || ' ' || a.name AS result_account
       FROM app.year_end_close y
       JOIN app.journal_entry e ON e.id = y.entry_id
       JOIN app.account a ON a.id = y.result_account_id
       WHERE y.fiscal_year_id = $1 AND app.depreciation_run_is_live(y.entry_id)`,
      [fy.id],
    )
  ).rows[0];
  const last = (
    await c.query<{ result_account_id: string }>(
      'SELECT result_account_id FROM app.year_end_close ORDER BY created_at DESC LIMIT 1',
    )
  ).rows[0];
  return {
    year: { id: fy.id, year: fy.year, endDate: fy.end_date, currency: fy.currency },
    nextYear: fy.year + 1,
    nextYearExists: (next.rowCount ?? 0) > 0,
    december: dec,
    accounts,
    preview,
    drafts: drafts ?? 0,
    close: live
      ? {
          id: live.id,
          entryId: live.entry_id,
          number: live.number,
          resultAccountId: live.result_account_id,
          resultAccount: live.result_account,
          stale: preview.lines.length > 0,
        }
      : null,
    lastResultAccountId: last?.result_account_id ?? null,
  };
}

export async function yearEndState(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<YearEndState | null> {
  return withTenant(pool, tenant, (c) => readState(c, periodId));
}

type Fail = { ok: false; error: string };

function failure(err: unknown, denied: string): Fail {
  if (err instanceof Refused) return { ok: false, error: err.message };
  if (err instanceof DatabaseError) {
    if (err.code === '42501') return { ok: false, error: denied };
    if (err.code === '23503') return { ok: false, error: 'Сметката не е намерена.' };
    if (['23514', '23505', '22023', '55000'].includes(err.code ?? '')) {
      return { ok: false, error: err.message };
    }
  }
  throw err;
}

/** Opens the year after the one of `periodId`, with its 12 months. */
export async function openNextYear(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<{ ok: true; year: number } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const st = await readState(c, periodId);
      if (!st) throw new Refused('Периодът не е намерен.');
      if (st.nextYearExists) throw new Refused(`${st.nextYear} г. вече е открита.`);
      await c.query('SELECT app.add_fiscal_year($1)', [st.nextYear]);
      return { ok: true as const, year: st.nextYear };
    });
  } catch (err) {
    return failure(err, 'Нямате право да откривате години в тази фирма.');
  }
}

/** Marks (or unmarks) accounts as closed at the end of the year. */
export async function setClosingAccounts(
  pool: Pool,
  tenant: ReportTenant,
  input: { ids?: string[]; prefixes?: string[]; closes: boolean },
): Promise<{ ok: true; changed: number } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const prefixes = (input.prefixes ?? []).map((p) => p.trim()).filter(Boolean);
      const r = await c.query(
        `UPDATE app.account SET closes_at_year_end = $3
         WHERE closes_at_year_end <> $3
           AND (id = ANY($1::uuid[]) OR (is_postable AND EXISTS (
                  SELECT 1 FROM unnest($2::text[]) AS x(p) WHERE code LIKE x.p || '%')))`,
        [input.ids ?? [], prefixes, input.closes],
      );
      return { ok: true as const, changed: r.rowCount ?? 0 };
    });
  } catch (err) {
    return failure(err, 'Нямате право да променяте сметкоплана.');
  }
}

/**
 * Posts the closing entry on the last day of the year: every position of the marked
 * accounts to zero, the net to `resultAccountId`.
 */
export async function closeYear(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  resultAccountId: string,
): Promise<{ ok: true; entryId: string; number: number; profit: string } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
        'year_end_close',
        tenant.companyId,
      ]);
      const st = await readState(c, periodId);
      if (!st) throw new Refused('Периодът не е намерен.');
      if (st.close) {
        throw new Refused(
          `${st.year.year} г. вече е приключена (статия № ${st.close.number}). За ново приключване първо отменете старото.`,
        );
      }
      if (st.december.locked) {
        throw new Refused(`Декември ${st.year.year} е заключен: приключването не се записва.`);
      }
      const result = st.accounts.find((a) => a.id === resultAccountId);
      if (result?.closes) {
        throw new Refused('Сметката за финансовия резултат е сред приключваните сметки.');
      }
      if (st.preview.lines.length === 0) {
        throw new Refused(
          st.accounts.some((a) => a.closes)
            ? 'Отбелязаните сметки нямат салда за приключване.'
            : 'Отбележете сметките за приходи и разходи, които се приключват.',
        );
      }
      const entryId = (
        await c.query<{ id: string }>(
          `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [
            tenant.officeId,
            tenant.companyId,
            st.december.id,
            st.year.endDate,
            `Приключване на приходите и разходите за ${st.year.year} г.`,
            tenant.userId,
          ],
        )
      ).rows[0]?.id;
      if (!entryId) throw new Error('journal_entry insert returned no id');
      let n = 0;
      const insert = (accountId: string, side: 'D' | 'C', amount: string, k?: Key) =>
        c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                         description, counterparty_id, document_number, document_date,
                                         cost_object_id, quantity)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
          [
            tenant.officeId,
            tenant.companyId,
            entryId,
            ++n,
            accountId,
            side,
            amount,
            k ? 'Приключване' : 'Финансов резултат',
            k?.counterpartyId ?? null,
            k?.documentNumber ?? null,
            k?.documentDate ?? null,
            k?.costObjectId ?? null,
            // The quantity is closed with the value.
            k ? lineQuantity(new Decimal(k.quantity).negated().toFixed(), side) : null,
          ],
        );
      for (const l of st.preview.lines) await insert(l.key.accountId, l.side, l.amount, l.key);
      if (st.preview.result) {
        await insert(resultAccountId, st.preview.result.side, st.preview.result.amount);
      }
      await c.query(
        `INSERT INTO app.year_end_close (office_id, company_id, fiscal_year_id, result_account_id, entry_id)
         VALUES ($1, $2, $3, $4, $5)`,
        [tenant.officeId, tenant.companyId, st.year.id, resultAccountId, entryId],
      );
      const number = (
        await c.query<{ number: number }>(
          `UPDATE app.journal_entry SET status = 'posted' WHERE id = $1 RETURNING number`,
          [entryId],
        )
      ).rows[0]?.number;
      if (number === undefined) throw new Error('posting returned no number');
      return { ok: true as const, entryId, number, profit: st.preview.profit };
    });
  } catch (err) {
    return failure(err, 'Нямате право да приключвате годината.');
  }
}

/** Undoes the close of the year by reversing its entry on the same day. */
export async function undoYearClose(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<{ ok: true; number: number } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const st = await readState(c, periodId);
      if (!st) throw new Refused('Периодът не е намерен.');
      if (!st.close) throw new Refused(`${st.year.year} г. не е приключена.`);
      if (st.december.locked) {
        throw new Refused(`Декември ${st.year.year} е заключен: отмяната не се записва.`);
      }
      const rev = (
        await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
          st.close.entryId,
          st.year.endDate,
          `Отмяна: приключване на приходите и разходите за ${st.year.year} г.`,
        ])
      ).rows[0]?.id;
      const number = (
        await c.query<{ number: number }>('SELECT number FROM app.journal_entry WHERE id = $1', [
          rev,
        ])
      ).rows[0]?.number;
      if (number === undefined) throw new Error('reversal has no number');
      return { ok: true as const, number };
    });
  } catch (err) {
    return failure(err, 'Нямате право да приключвате годината.');
  }
}
