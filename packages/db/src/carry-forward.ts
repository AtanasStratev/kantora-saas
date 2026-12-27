/**
 * Пренос на салдата в новата година (Phase 6, step 8, ADR-0042): the closing balances of
 * the year, per position, become the opening lines of the next year. Same ledger currency
 * in both years; BGN 2025 → EUR 2026 is the conversion (euro-conversion.ts).
 */
import { carryForward, lineQuantity, type CarryForward } from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

class Refused extends Error {}

export type CarryKey = {
  accountId: string;
  code: string;
  name: string;
  counterpartyId: string | null;
  counterpartyName: string | null;
  documentNumber: string | null;
  documentDate: string | null;
  costObjectId: string | null;
  currency: string | null;
};

type Year = { id: string; year: number; startDate: string; currency: string };

export type CarryForwardState = {
  from: Year;
  /** The next year, if it is open in the system. */
  to: (Year & { januaryId: string; januaryLocked: boolean }) | null;
  preview: CarryForward<CarryKey>;
  /** Signed quantity of the positions of accounts with a unit (ADR-0066). */
  quantities: Map<CarryKey, string>;
  /** Accounts with a quantity but no value: an opening line needs a value. */
  quantityOnly: string[];
  /** Why the carry-forward cannot be made now. */
  blockers: string[];
  /** Draft entries of the old year: not in the books, not carried. */
  drafts: number;
  run: { entryId: string; number: number; stale: boolean } | null;
  /** Opening lines of the new year from another source (conversion or import). */
  otherOpening: number | null;
  source: string[];
};

/** The old year's positions with a balance: a later difference means the year was corrected. */
const fingerprint = (
  ps: { key: CarryKey; balance: string; currencyBalance: string; quantity: string }[],
) =>
  ps
    .filter((p) => !new Decimal(p.balance).isZero() || !new Decimal(p.currencyBalance).isZero())
    .map((p) =>
      [
        p.key.accountId,
        p.key.counterpartyId,
        p.key.documentNumber,
        p.key.costObjectId,
        p.key.currency,
        new Decimal(p.balance).toFixed(2),
        new Decimal(p.currencyBalance).toFixed(2),
        // Only when there is one, so carry-forwards made before quantities stay valid.
        ...(new Decimal(p.quantity).isZero() ? [] : [new Decimal(p.quantity).toFixed()]),
      ].join('|'),
    )
    .sort();

async function readState(c: PoolClient, periodId: string): Promise<CarryForwardState | null> {
  const from = (
    await c.query<{ id: string; year: number; start_date: string; currency: string }>(
      `SELECT fy.id, fy.year, fy.start_date::text, fy.ledger_currency::text AS currency
       FROM app.period p JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id WHERE p.id = $1`,
      [periodId],
    )
  ).rows[0];
  if (!from) return null;
  const toRow = (
    await c.query<{
      id: string;
      year: number;
      start_date: string;
      currency: string;
      january_id: string;
      january_locked: boolean;
    }>(
      `SELECT fy.id, fy.year, fy.start_date::text, fy.ledger_currency::text AS currency,
              p.id AS january_id, p.locked_at IS NOT NULL AS january_locked
       FROM app.fiscal_year fy JOIN app.period p ON p.fiscal_year_id = fy.id AND p.month = 1
       WHERE fy.year = $1`,
      [from.year + 1],
    )
  ).rows[0];
  const rows = (
    await c.query<{
      account_id: string;
      code: string;
      name: string;
      is_currency: boolean;
      closes: boolean;
      counterparty_id: string | null;
      counterparty_name: string | null;
      document_number: string | null;
      document_date: string | null;
      cost_object_id: string | null;
      currency: string | null;
      balance: string;
      cur: string;
      qty: string;
    }>(
      `SELECT a.id AS account_id, a.code, a.name, a.is_currency, a.closes_at_year_end AS closes,
              l.counterparty_id, cp.name AS counterparty_name, l.document_number,
              min(l.document_date)::text AS document_date, l.cost_object_id,
              CASE WHEN a.is_currency THEN l.doc_currency END AS currency,
              sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END)::text AS balance,
              coalesce(sum(CASE l.side WHEN 'D' THEN l.doc_amount ELSE -l.doc_amount END), 0)::text AS cur,
              coalesce(sum(CASE l.side WHEN 'D' THEN l.quantity ELSE -l.quantity END), 0)::text AS qty
       FROM app.journal_line l
       JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
       JOIN app.period p ON p.id = e.period_id AND p.fiscal_year_id = $1
       JOIN app.account a ON a.id = l.account_id
       LEFT JOIN app.counterparty cp ON cp.id = l.counterparty_id
       GROUP BY a.id, a.code, a.name, a.is_currency, a.closes_at_year_end, l.counterparty_id,
                cp.name, l.document_number, l.cost_object_id,
                CASE WHEN a.is_currency THEN l.doc_currency END`,
      [from.id],
    )
  ).rows.sort(
    (x, y) =>
      x.code.localeCompare(y.code, 'bg', { numeric: true }) ||
      (x.counterparty_name ?? '').localeCompare(y.counterparty_name ?? '', 'bg') ||
      (x.document_number ?? '').localeCompare(y.document_number ?? ''),
  );
  const positions = rows.map((r) => {
    // A currency of its own only on a currency account and when it is not the ledger currency.
    const foreign = r.is_currency && r.currency && r.currency !== from.currency ? r.currency : null;
    return {
      key: {
        accountId: r.account_id,
        code: r.code,
        name: r.name,
        counterpartyId: r.counterparty_id,
        counterpartyName: r.counterparty_name,
        documentNumber: r.document_number,
        documentDate: r.document_date,
        costObjectId: r.cost_object_id,
        currency: foreign,
      },
      balance: r.balance,
      currency: foreign,
      currencyBalance: foreign ? r.cur : '0',
      quantity: r.qty,
      closes: r.closes,
    };
  });
  const preview = carryForward(positions);
  const source = fingerprint(positions);
  const withQuantity = positions.filter((p) => !new Decimal(p.quantity).isZero());

  const blockers: string[] = [];
  if (!toRow) blockers.push(`${from.year + 1} г. не е открита.`);
  else if (toRow.currency !== from.currency) {
    blockers.push(
      `${from.year} г. е в лева, а ${toRow.year} г. в евро: салдата се превалутират на екрана „Превалутиране“, не се пренасят.`,
    );
  }
  const unclosed = [
    ...new Set(
      positions.filter((p) => p.closes && !new Decimal(p.balance).isZero()).map((p) => p.key.code),
    ),
  ];
  if (unclosed.length) {
    blockers.push(
      `Сметките за приходи и разходи имат салда (${unclosed.join(', ')}): първо приключете ${from.year} г.`,
    );
  }
  if (preview.currencyOnly.length) {
    blockers.push(
      `Позиции с валутно салдо и нулево салдо в ${from.currency === 'EUR' ? 'евро' : 'лева'} (${[
        ...new Set(preview.currencyOnly.map((k) => `${k.code} ${k.currency ?? ''}`.trim())),
      ].join(', ')}): направете преоценката на валутата към 31.12.`,
    );
  }
  if (!preview.lines.length) blockers.push(`${from.year} г. няма салда за пренос.`);
  if (preview.debit !== preview.credit) {
    // Posted entries balance, so this means data outside the rules: never carry it.
    blockers.push(
      `Дебитът и кредитът на салдата не са равни (${preview.debit} / ${preview.credit}).`,
    );
  }
  if (toRow?.january_locked) blockers.push(`Януари ${toRow.year} е заключен.`);

  const drafts =
    (
      await c.query<{ n: number }>(
        `SELECT count(*)::int AS n FROM app.journal_entry e JOIN app.period p ON p.id = e.period_id
         WHERE p.fiscal_year_id = $1 AND e.status = 'draft'`,
        [from.id],
      )
    ).rows[0]?.n ?? 0;

  let run: CarryForwardState['run'] = null;
  let otherOpening: number | null = null;
  if (toRow) {
    const live = (
      await c.query<{ entry_id: string; number: number; source: string[] }>(
        `SELECT r.entry_id, e.number, r.source FROM app.carry_forward_run r
         JOIN app.journal_entry e ON e.id = r.entry_id
         WHERE r.to_year_id = $1 AND app.depreciation_run_is_live(r.entry_id)`,
        [toRow.id],
      )
    ).rows[0];
    if (live) {
      run = {
        entryId: live.entry_id,
        number: live.number,
        stale: JSON.stringify(live.source) !== JSON.stringify(source),
      };
    }
    otherOpening =
      (
        await c.query<{ number: number }>(
          `SELECT x.number FROM app.journal_entry x JOIN app.period p ON p.id = x.period_id
           WHERE p.fiscal_year_id = $1 AND x.status = 'posted' AND x.reverses_entry_id IS NULL
             AND EXISTS (SELECT 1 FROM app.journal_line l WHERE l.entry_id = x.id AND l.is_opening)
             AND app.depreciation_run_is_live(x.id)
             AND NOT EXISTS (SELECT 1 FROM app.carry_forward_run r WHERE r.entry_id = x.id)
           LIMIT 1`,
          [toRow.id],
        )
      ).rows[0]?.number ?? null;
    if (otherOpening !== null) {
      blockers.push(
        `${toRow.year} г. вече има начални салда от друг източник (статия № ${otherOpening}). Сторнирайте я, ако салдата трябва да дойдат от ${from.year} г.`,
      );
    }
  }

  return {
    from: { id: from.id, year: from.year, startDate: from.start_date, currency: from.currency },
    to: toRow
      ? {
          id: toRow.id,
          year: toRow.year,
          startDate: toRow.start_date,
          currency: toRow.currency,
          januaryId: toRow.january_id,
          januaryLocked: toRow.january_locked,
        }
      : null,
    preview,
    quantities: new Map(withQuantity.map((p) => [p.key, p.quantity])),
    quantityOnly: [
      ...new Set(
        withQuantity
          .filter((p) => !p.closes && new Decimal(p.balance).isZero())
          .map((p) => p.key.code),
      ),
    ],
    blockers,
    drafts,
    run,
    otherOpening,
    source,
  };
}

export async function carryForwardState(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<CarryForwardState | null> {
  return withTenant(pool, tenant, (c) => readState(c, periodId));
}

type Fail = { ok: false; error: string };

function failure(err: unknown): Fail {
  if (err instanceof Refused) return { ok: false, error: err.message };
  if (err instanceof DatabaseError) {
    if (err.code === '42501') {
      return { ok: false, error: 'Нямате право да осчетоводявате в тази фирма.' };
    }
    if (['23514', '23505', '22023', '55000'].includes(err.code ?? '')) {
      return { ok: false, error: err.message };
    }
  }
  throw err;
}

async function reverse(c: PoolClient, entryId: string, date: string, description: string) {
  const id = (
    await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
      entryId,
      date,
      description,
    ])
  ).rows[0]?.id;
  const number = (
    await c.query<{ number: number }>('SELECT number FROM app.journal_entry WHERE id = $1', [id])
  ).rows[0]?.number;
  if (number === undefined) throw new Error('reversal has no number');
  return number;
}

/**
 * Posts the opening entry of the next year. With `redo`, a live carry-forward is first
 * reversed (the old year was corrected after it): both in one transaction.
 */
export async function runCarryForward(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  opts: { redo?: boolean } = {},
): Promise<
  { ok: true; entryId: string; number: number; lines: number; reversed: number | null } | Fail
> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
        'carry_forward',
        tenant.companyId,
      ]);
      const st = await readState(c, periodId);
      if (!st) throw new Refused('Периодът не е намерен.');
      if (st.blockers.length || !st.to) throw new Refused(st.blockers.join(' '));
      const to = st.to;
      let reversed: number | null = null;
      if (st.run) {
        if (!opts.redo) {
          throw new Refused(
            `Салдата вече са пренесени (статия № ${st.run.number}). За нов пренос първо сторнирайте стария.`,
          );
        }
        reversed = await reverse(
          c,
          st.run.entryId,
          to.startDate,
          `Сторно на преноса на салдата от ${st.from.year} г. (годината е поправена)`,
        );
      }
      const entryId = (
        await c.query<{ id: string }>(
          `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
           VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
          [
            tenant.officeId,
            tenant.companyId,
            to.januaryId,
            to.startDate,
            `Начални салда: пренос от 31.12.${st.from.year}`,
            tenant.userId,
          ],
        )
      ).rows[0]?.id;
      if (!entryId) throw new Error('journal_entry insert returned no id');
      let n = 0;
      for (const l of st.preview.lines) {
        await c.query(
          `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount,
                                         description, doc_currency, doc_amount, counterparty_id,
                                         document_number, document_date, cost_object_id, is_opening, quantity)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'Начално салдо', $8, $9, $10, $11, $12, $13, true, $14)`,
          [
            tenant.officeId,
            tenant.companyId,
            entryId,
            ++n,
            l.key.accountId,
            l.side,
            l.amount,
            l.currency,
            l.currencyAmount,
            l.key.counterpartyId,
            l.key.documentNumber,
            l.key.documentDate,
            l.key.costObjectId,
            lineQuantity(st.quantities.get(l.key) ?? '0', l.side),
          ],
        );
      }
      await c.query(
        `INSERT INTO app.carry_forward_run (office_id, company_id, from_year_id, to_year_id, entry_id, source)
         VALUES ($1, $2, $3, $4, $5, $6)`,
        [tenant.officeId, tenant.companyId, st.from.id, to.id, entryId, JSON.stringify(st.source)],
      );
      const number = (
        await c.query<{ number: number }>(
          `UPDATE app.journal_entry SET status = 'posted' WHERE id = $1 RETURNING number`,
          [entryId],
        )
      ).rows[0]?.number;
      if (number === undefined) throw new Error('posting returned no number');
      return { ok: true as const, entryId, number, lines: n, reversed };
    });
  } catch (err) {
    return failure(err);
  }
}

/** Undoes the carry-forward by reversing its entry on the first day of the new year. */
export async function undoCarryForward(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<{ ok: true; number: number } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const st = await readState(c, periodId);
      if (!st?.to) throw new Refused('Периодът не е намерен.');
      if (!st.run) throw new Refused('Салдата не са пренесени.');
      if (st.to.januaryLocked) throw new Refused(`Януари ${st.to.year} е заключен.`);
      return {
        ok: true as const,
        number: await reverse(
          c,
          st.run.entryId,
          st.to.startDate,
          `Отмяна: пренос на салдата от ${st.from.year} г.`,
        ),
      };
    });
  } catch (err) {
    return failure(err);
  }
}
