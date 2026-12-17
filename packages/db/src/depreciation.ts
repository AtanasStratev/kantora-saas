/**
 * The monthly accrual of depreciation (migration 20261219100000, ADR-0033). One run per
 * month posts one entry dated the period's last day: per group, Дт the expense account and
 * Кт the accumulated depreciation account the asset carries. What each asset was charged
 * is stored in depreciation_line. The amounts are read and posted in ONE transaction.
 */
import { accountingPlan, monthlyAccrual, type Money, type YearMonth } from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import type { ReportTenant } from './reports';
import { loadChanges, planChanges } from './fixed-assets';
import { withTenant } from './tenant';

export type AccrualLine = {
  assetId: string;
  inventoryNo: string;
  name: string;
  groupName: string;
  amount: string;
  /** More than 1: the accrual catches up missed months. */
  months: number;
};

export type AccrualGroup = {
  groupName: string;
  expenseAccountId: string;
  expenseCode: string;
  depreciationAccountId: string;
  depreciationCode: string;
  amount: string;
};

export type LiveRun = { id: string; entryId: string; number: number | null; total: string };

export type DepreciationPreview = {
  period: {
    id: string;
    year: number;
    month: number;
    endDate: string;
    locked: boolean;
    currency: Money;
  };
  /** The live run of this month, if it is already accrued. */
  run: LiveRun | null;
  /** The latest month with a live run after this one (this month can't be accrued). */
  later: YearMonth | null;
  lines: AccrualLine[];
  groups: AccrualGroup[];
  total: string;
};

type AssetRow = {
  id: string;
  inventory_no: string;
  name: string;
  group_name: string;
  put_in_use_date: string;
  cost: string;
  currency: Money;
  residual_value: string;
  useful_life_months: number;
  expense_account_id: string;
  expense_code: string;
  depreciation_account_id: string;
  depreciation_code: string;
  posted_bgn: string;
  posted_eur: string;
  last_year: number | null;
  last_month: number | null;
  disposed_on: string | null;
  opening_date: string | null;
  opening_accumulated: string | null;
};

const LIVE =
  'NOT EXISTS (SELECT 1 FROM app.journal_entry x WHERE x.reverses_entry_id = r.entry_id)';

async function compute(c: PoolClient, periodId: string): Promise<DepreciationPreview | null> {
  const p = (
    await c.query<{
      id: string;
      year: number;
      month: number;
      end_date: string;
      locked: boolean;
      currency: Money;
    }>(
      `SELECT p.id, fy.year, p.month, p.end_date::text, p.locked_at IS NOT NULL AS locked,
              fy.ledger_currency::text AS currency
       FROM app.period p JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id WHERE p.id = $1`,
      [periodId],
    )
  ).rows[0];
  if (!p) return null;
  const period = {
    id: p.id,
    year: p.year,
    month: p.month,
    endDate: p.end_date,
    locked: p.locked,
    currency: p.currency,
  };
  const run = (
    await c.query<{ id: string; entry_id: string; number: number | null; total: string }>(
      `SELECT r.id, r.entry_id, e.number,
              coalesce((SELECT sum(amount) FROM app.depreciation_line WHERE run_id = r.id), 0)::text AS total
       FROM app.depreciation_run r JOIN app.journal_entry e ON e.id = r.entry_id
       WHERE r.period_id = $1 AND ${LIVE}`,
      [periodId],
    )
  ).rows[0];
  const later = (
    await c.query<{ year: number; month: number }>(
      `SELECT fy.year, lp.month
       FROM app.depreciation_run r
       JOIN app.period lp ON lp.id = r.period_id
       JOIN app.fiscal_year fy ON fy.id = lp.fiscal_year_id
       WHERE lp.end_date > $1 AND ${LIVE}
       ORDER BY lp.end_date DESC LIMIT 1`,
      [period.endDate],
    )
  ).rows[0];
  const from = (await c.query<{ year: number }>('SELECT min(year) AS year FROM app.fiscal_year'))
    .rows[0]?.year;
  const booksFrom: YearMonth = { year: from ?? period.year, month: 1 };
  const assets = await c.query<AssetRow>(
    `SELECT f.id, f.inventory_no, f.name, g.name AS group_name, f.put_in_use_date::text,
            f.cost::text, f.currency::text, f.residual_value::text, f.useful_life_months,
            f.expense_account_id, ea.code AS expense_code,
            f.depreciation_account_id, da.code AS depreciation_code,
            coalesce(sum(l.amount) FILTER (WHERE l.currency = 'BGN'), 0)::text AS posted_bgn,
            coalesce(sum(l.amount) FILTER (WHERE l.currency = 'EUR'), 0)::text AS posted_eur,
            (array_agg(fy.year ORDER BY lp.end_date DESC) FILTER (WHERE l.id IS NOT NULL))[1] AS last_year,
            (array_agg(lp.month ORDER BY lp.end_date DESC) FILTER (WHERE l.id IS NOT NULL))[1] AS last_month,
            app.fixed_asset_disposed_on(f.id)::text AS disposed_on,
            f.opening_date::text, f.opening_accumulated::text
     FROM app.fixed_asset f
     JOIN app.asset_group g ON g.id = f.group_id
     JOIN app.account ea ON ea.id = f.expense_account_id
     JOIN app.account da ON da.id = f.depreciation_account_id
     LEFT JOIN (app.depreciation_line l
                JOIN app.depreciation_run r ON r.id = l.run_id AND ${LIVE}
                JOIN app.period lp ON lp.id = r.period_id
                JOIN app.fiscal_year fy ON fy.id = lp.fiscal_year_id)
       ON l.asset_id = f.id
     WHERE f.put_in_use_date IS NOT NULL AND f.put_in_use_date <= $1
     GROUP BY f.id, g.name, ea.code, da.code
     ORDER BY length(f.inventory_no), f.inventory_no`,
    [period.endDate],
  );
  const changes = await loadChanges(
    c,
    assets.rows.map((a) => a.id),
  );
  const lines: AccrualLine[] = [];
  const rowOf = new Map<string, AssetRow>();
  for (const a of assets.rows) {
    const plan = accountingPlan({
      cost: a.cost,
      residualValue: a.residual_value,
      usefulLifeMonths: a.useful_life_months,
      putInUseDate: a.put_in_use_date,
      currency: a.currency,
      changes: planChanges(changes.get(a.id) ?? []),
      disposalDate: a.disposed_on,
      opening:
        a.opening_date && a.opening_accumulated !== null
          ? { date: a.opening_date, accumulated: a.opening_accumulated, taxAccumulated: null }
          : null,
    });
    const accrual = monthlyAccrual({
      plan,
      period,
      currency: period.currency,
      postedBgn: a.posted_bgn,
      postedEur: a.posted_eur,
      lastPosted:
        a.last_year !== null && a.last_month !== null
          ? { year: a.last_year, month: a.last_month }
          : null,
      booksFrom,
    });
    if (!accrual) continue;
    lines.push({
      assetId: a.id,
      inventoryNo: a.inventory_no,
      name: a.name,
      groupName: a.group_name,
      amount: accrual.amount,
      months: accrual.months,
    });
    rowOf.set(a.id, a);
  }
  const byKey = new Map<string, AccrualGroup>();
  for (const l of lines) {
    const row = rowOf.get(l.assetId);
    if (!row) continue;
    const key = `${l.groupName}|${row.expense_account_id}|${row.depreciation_account_id}`;
    const g = byKey.get(key) ?? {
      groupName: l.groupName,
      expenseAccountId: row.expense_account_id,
      expenseCode: row.expense_code,
      depreciationAccountId: row.depreciation_account_id,
      depreciationCode: row.depreciation_code,
      amount: '0.00',
    };
    g.amount = new Decimal(g.amount).plus(l.amount).toFixed(2);
    byKey.set(key, g);
  }
  const groups = [...byKey.values()].sort(
    (x, y) =>
      x.groupName.localeCompare(y.groupName, 'bg') ||
      x.expenseCode.localeCompare(y.expenseCode, 'bg', { numeric: true }),
  );
  const total = lines.reduce((s, l) => s.plus(l.amount), new Decimal(0)).toFixed(2);
  return {
    period,
    run: run
      ? {
          id: run.id,
          entryId: run.entry_id,
          number: run.number,
          total: new Decimal(run.total).toFixed(2),
        }
      : null,
    later: later ?? null,
    lines,
    groups,
    total,
  };
}

export async function depreciationPreview(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<DepreciationPreview | null> {
  return withTenant(pool, tenant, (c) => compute(c, periodId));
}

const MONTHS = [
  'януари',
  'февруари',
  'март',
  'април',
  'май',
  'юни',
  'юли',
  'август',
  'септември',
  'октомври',
  'ноември',
  'декември',
];
export const monthName = (p: YearMonth) => `${MONTHS[p.month - 1] ?? p.month} ${p.year}`;

class Refused extends Error {}

function failure(err: unknown): { ok: false; error: string } {
  if (err instanceof Refused) return { ok: false, error: err.message };
  if (err instanceof DatabaseError) {
    if (err.code === '42501') return { ok: false, error: 'Нямате право да осчетоводявате.' };
    if (err.code === '23514' || err.code === '23505' || err.code === '22023') {
      return { ok: false, error: err.message };
    }
  }
  throw err;
}

export type PostResult =
  | { ok: true; entryId: string; number: number; total: string; assets: number }
  | { ok: false; error: string };

/** Posts the accrual of `periodId`: one entry, a debit and a credit line per group. */
export async function postDepreciation(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<PostResult> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      // Serialize with other runs of the company before reading what is posted.
      await c.query(`SELECT pg_advisory_xact_lock(hashtext('depreciation_run'), hashtext($1))`, [
        tenant.companyId,
      ]);
      const pv = await compute(c, periodId);
      if (!pv) throw new Refused('Периодът не е намерен.');
      if (pv.period.locked) {
        throw new Refused('Периодът е заключен: амортизации в него не се начисляват.');
      }
      if (pv.run) {
        throw new Refused(
          'Амортизациите за този месец вече са начислени. За ново начисляване първо отменете старото.',
        );
      }
      if (pv.later) {
        throw new Refused(
          `Вече има начисляване за ${monthName(pv.later)}: по-ранен месец не може да се начисли след него.`,
        );
      }
      if (pv.lines.length === 0)
        throw new Refused('Няма амортизации за начисляване за този месец.');
      const e = await c.query<{ id: string }>(
        `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
         VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
        [
          tenant.officeId,
          tenant.companyId,
          periodId,
          pv.period.endDate,
          `Амортизации за ${monthName(pv.period)}`,
          tenant.userId,
        ],
      );
      const entryId = e.rows[0]?.id;
      if (!entryId) throw new Error('journal_entry insert returned no id');
      let n = 0;
      for (const g of pv.groups) {
        for (const [accountId, side] of [
          [g.expenseAccountId, 'D'],
          [g.depreciationAccountId, 'C'],
        ] as const) {
          await c.query(
            `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, description)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
            [
              tenant.officeId,
              tenant.companyId,
              entryId,
              ++n,
              accountId,
              side,
              g.amount,
              `Амортизация: ${g.groupName}`,
            ],
          );
        }
      }
      const run = await c.query<{ id: string }>(
        `INSERT INTO app.depreciation_run (office_id, company_id, period_id, entry_id)
         VALUES ($1, $2, $3, $4) RETURNING id`,
        [tenant.officeId, tenant.companyId, periodId, entryId],
      );
      const runId = run.rows[0]?.id;
      for (const l of pv.lines) {
        await c.query(
          `INSERT INTO app.depreciation_line (office_id, company_id, run_id, asset_id, amount, currency, months)
           VALUES ($1, $2, $3, $4, $5, $6, $7)`,
          [
            tenant.officeId,
            tenant.companyId,
            runId,
            l.assetId,
            l.amount,
            pv.period.currency,
            l.months,
          ],
        );
      }
      const posted = await c.query<{ number: number }>(
        `UPDATE app.journal_entry SET status = 'posted' WHERE id = $1 RETURNING number`,
        [entryId],
      );
      const number = posted.rows[0]?.number;
      if (number === undefined) throw new Error('posting returned no number');
      return { ok: true as const, entryId, number, total: pv.total, assets: pv.lines.length };
    });
  } catch (err) {
    return failure(err);
  }
}

/** Undoes a run by reversing its entry on the period's last day. */
export async function reverseDepreciation(
  pool: Pool,
  tenant: ReportTenant,
  runId: string,
): Promise<{ ok: true; number: number } | { ok: false; error: string }> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const r = (
        await c.query<{
          entry_id: string;
          end_date: string;
          year: number;
          month: number;
          live: boolean;
        }>(
          `SELECT r.entry_id, p.end_date::text, fy.year, p.month, ${LIVE} AS live
           FROM app.depreciation_run r
           JOIN app.period p ON p.id = r.period_id
           JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id
           WHERE r.id = $1`,
          [runId],
        )
      ).rows[0];
      if (!r) throw new Refused('Начисляването не е намерено.');
      if (!r.live) throw new Refused('Начисляването вече е отменено.');
      const rev = (
        await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
          r.entry_id,
          r.end_date,
          `Отмяна: амортизации за ${monthName(r)}`,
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
    return failure(err);
  }
}

export type DepreciationRun = {
  id: string;
  year: number;
  month: number;
  number: number;
  total: string;
  currency: Money;
  assets: number;
  reversedBy: number | null;
};

/** All runs, newest month first; reversed ones say by which entry. */
export async function depreciationRuns(
  pool: Pool,
  tenant: ReportTenant,
): Promise<DepreciationRun[]> {
  return withTenant(pool, tenant, async (c) =>
    (
      await c.query<{
        id: string;
        year: number;
        month: number;
        number: number;
        total: string;
        currency: Money;
        assets: number;
        reversed_by: number | null;
      }>(
        `SELECT r.id, fy.year, p.month, e.number, fy.ledger_currency::text AS currency,
                coalesce(sum(l.amount), 0)::text AS total, count(l.id)::int AS assets,
                (SELECT x.number FROM app.journal_entry x WHERE x.reverses_entry_id = r.entry_id) AS reversed_by
         FROM app.depreciation_run r
         JOIN app.journal_entry e ON e.id = r.entry_id
         JOIN app.period p ON p.id = r.period_id
         JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id
         LEFT JOIN app.depreciation_line l ON l.run_id = r.id
         GROUP BY r.id, fy.year, p.month, p.end_date, e.number, fy.ledger_currency, r.created_at
         ORDER BY p.end_date DESC, r.created_at DESC`,
      )
    ).rows.map((r) => ({
      id: r.id,
      year: r.year,
      month: r.month,
      number: r.number,
      total: new Decimal(r.total).toFixed(2),
      currency: r.currency,
      assets: r.assets,
      reversedBy: r.reversed_by,
    })),
  );
}
