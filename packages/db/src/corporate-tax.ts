/**
 * Данъчен финансов резултат и корпоративен данък за годината (Phase 6, step 4, ADR-0039).
 * The figures are grouped by article of ЗКПО: the rows of the ГДД form are not in
 * docs/legal yet, so nothing here is numbered after them.
 */
import {
  corporateTax,
  lossRemaining,
  type CorporateTax,
  type TaxAdjustment,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import { assetTaxYear } from './asset-reports';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

class Refused extends Error {}

function one<T>(rows: T[]): T {
  const r = rows[0];
  if (r === undefined) throw new Error('query returned no row');
  return r;
}

type Money = 'BGN' | 'EUR';

export type TaxLine = TaxAdjustment & {
  id: string | null;
  /** Fixed asset lines are computed (id null) and cannot be removed. */
  source: 'assets' | 'manual';
  difference: 'permanent' | 'temporary' | 'other';
  legalBasis: string;
  description: string;
};

export type TaxLoss = {
  year: number;
  /** Where the loss comes from: entered as opening, or the tax result of a year here. */
  source: 'opening' | 'return';
  openingId: string | null;
  currency: Money;
  amount: string;
  /** What is left in the currency of this year. */
  remaining: string;
};

export type CorporateTaxState = {
  year: { id: string; year: number; endDate: string; currency: Money };
  december: { id: string; locked: boolean };
  /** Accounting result before tax, from the accounts closed at year end. */
  accountingResult: string;
  revenue: string;
  expense: string;
  markedAccounts: number;
  lines: TaxLine[];
  losses: TaxLoss[];
  params: { ratePercent: string; offsetPercent: string; carryYears: number } | null;
  missingParams: string[];
  calc: CorporateTax | null;
  assetsSkipped: number;
  /** The previous fiscal year is in the system without a recorded tax result. */
  previousWithoutReturn: number | null;
  live: {
    id: string;
    entryId: string | null;
    number: number | null;
    taxResult: string;
    taxAmount: string;
    lossDeducted: { year: number; amount: string }[];
    /** The figures today differ from the recorded ones. */
    stale: boolean;
  } | null;
  /** A later year has a recorded tax result: this one cannot be revoked. */
  laterYear: number | null;
  defaults: { expenseAccountId: string | null; payableAccountId: string | null };
};

const money = (v: string | null | undefined) => new Decimal(v ?? '0').toFixed(2);

/** Entries that are not part of the result: the closing and the tax entries, and their storno. */
const NOT_RESULT = `NOT EXISTS (
  SELECT 1 FROM app.year_end_close y WHERE y.entry_id IN (e.id, e.reverses_entry_id)
  UNION ALL
  SELECT 1 FROM app.tax_return t WHERE t.entry_id IN (e.id, e.reverses_entry_id))`;

async function param(c: PoolClient, key: string, date: string): Promise<string | null> {
  const v =
    (
      await c.query<{ v: string }>(
        `SELECT value_numeric::text AS v FROM app.legal_parameter
         WHERE key = $1 AND valid_from <= $2 AND (valid_to IS NULL OR $2 <= valid_to)`,
        [key, date],
      )
    ).rows[0]?.v ?? null;
  return v === null ? null : new Decimal(v).toString();
}

async function readState(
  c: PoolClient,
  periodId: string,
  assets: Awaited<ReturnType<typeof assetTaxYear>>,
): Promise<CorporateTaxState | null> {
  const fy = (
    await c.query<{ id: string; year: number; end_date: string; currency: Money }>(
      `SELECT fy.id, fy.year, fy.end_date::text, fy.ledger_currency::text AS currency
       FROM app.period p JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id WHERE p.id = $1`,
      [periodId],
    )
  ).rows[0];
  if (!fy) return null;
  const dec = (
    await c.query<{ id: string; locked: boolean }>(
      `SELECT id, locked_at IS NOT NULL AS locked FROM app.period
       WHERE fiscal_year_id = $1 AND month = 12`,
      [fy.id],
    )
  ).rows[0];
  if (!dec) return null;

  const res = one(
    (
      await c.query<{ marked: number; revenue: string | null; expense: string | null }>(
        `WITH b AS (
         SELECT a.id, sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END) AS balance
         FROM app.journal_line l
         JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
         JOIN app.period p ON p.id = e.period_id AND p.fiscal_year_id = $1
         JOIN app.account a ON a.id = l.account_id AND a.closes_at_year_end
         WHERE ${NOT_RESULT}
         GROUP BY a.id)
       SELECT (SELECT count(*)::int FROM app.account WHERE closes_at_year_end) AS marked,
              (SELECT -sum(balance) FROM b WHERE balance < 0)::text AS revenue,
              (SELECT sum(balance) FROM b WHERE balance > 0)::text AS expense`,
        [fy.id],
      )
    ).rows,
  );
  const revenue = money(res.revenue);
  const expense = money(res.expense);
  const accountingResult = new Decimal(revenue).minus(expense).toFixed(2);

  const lines: TaxLine[] = [];
  if (assets && assets.currency === fy.currency) {
    const t = assets.total;
    const auto: [string, 'increase' | 'decrease', 'temporary', string, string][] = [
      [t.accounting, 'increase', 'temporary', 'ЗКПО, чл. 54, ал. 2', 'Счетоводна амортизация'],
      [t.tax, 'decrease', 'temporary', 'ЗКПО, чл. 54, ал. 1', 'Данъчна амортизация'],
      [
        t.disposalIncrease,
        'increase',
        'temporary',
        'ЗКПО, чл. 66, ал. 1',
        'Отписани активи: балансова стойност',
      ],
      [
        t.disposalDecrease,
        'decrease',
        'temporary',
        'ЗКПО, чл. 66, ал. 2',
        'Отписани активи: данъчна стойност',
      ],
    ];
    for (const [amount, direction, difference, legalBasis, description] of auto) {
      if (new Decimal(amount).isZero()) continue;
      lines.push({
        id: null,
        source: 'assets',
        direction,
        difference,
        amount: money(amount),
        legalBasis,
        description,
      });
    }
  }
  const manual = await c.query<{
    id: string;
    direction: 'increase' | 'decrease';
    difference: TaxLine['difference'];
    amount: string;
    legal_basis: string;
    description: string;
  }>(
    `SELECT id, direction, difference, amount::text, legal_basis, description
     FROM app.tax_adjustment WHERE fiscal_year_id = $1 ORDER BY created_at, id`,
    [fy.id],
  );
  for (const m of manual.rows) {
    lines.push({
      id: m.id,
      source: 'manual',
      direction: m.direction,
      difference: m.difference,
      amount: money(m.amount),
      legalBasis: m.legal_basis,
      description: m.description,
    });
  }

  // Losses: opening ones and those of recorded years before this one; their deductions.
  const returns = (
    await c.query<{
      id: string;
      year: number;
      currency: Money;
      entry_id: string | null;
      number: number | null;
      accounting_result: string;
      increases: string;
      decreases: string;
      tax_result: string;
      tax_amount: string;
      loss_deducted: { year: number; amount: string }[];
      expense_account_id: string | null;
      payable_account_id: string | null;
    }>(
      `SELECT r.id, fy.year, fy.ledger_currency::text AS currency, r.entry_id, e.number,
              r.accounting_result::text, r.increases::text, r.decreases::text,
              r.tax_result::text, r.tax_amount::text, r.loss_deducted,
              r.expense_account_id, r.payable_account_id
       FROM app.tax_return r JOIN app.fiscal_year fy ON fy.id = r.fiscal_year_id
       LEFT JOIN app.journal_entry e ON e.id = r.entry_id
       WHERE app.tax_return_is_live(r) ORDER BY fy.year`,
    )
  ).rows;
  const openings = (
    await c.query<{ id: string; loss_year: number; currency: Money; amount: string; used: string }>(
      `SELECT id, loss_year, currency::text, amount::text, used_before::text AS used
       FROM app.tax_loss_opening ORDER BY loss_year`,
    )
  ).rows;
  const earlier = returns.filter((r) => r.year < fy.year);
  const losses: TaxLoss[] = [];
  const sources = [
    ...openings
      .filter((o) => o.loss_year < fy.year)
      .map((o) => ({
        year: o.loss_year,
        source: 'opening' as const,
        openingId: o.id,
        currency: o.currency,
        amount: o.amount,
        used: o.used,
      })),
    ...earlier
      .filter((r) => new Decimal(r.tax_result).isNegative())
      .map((r) => ({
        year: r.year,
        source: 'return' as const,
        openingId: null,
        currency: r.currency,
        amount: new Decimal(r.tax_result).negated().toFixed(2),
        used: '0',
      })),
  ].sort((a, b) => a.year - b.year);
  for (const s of sources) {
    const parts = [
      { currency: s.currency, amount: s.amount },
      { currency: s.currency, amount: new Decimal(s.used).negated().toFixed(2) },
      ...earlier.flatMap((r) =>
        r.loss_deducted
          .filter((d) => d.year === s.year)
          .map((d) => ({
            currency: r.currency,
            amount: new Decimal(d.amount).negated().toFixed(2),
          })),
      ),
    ];
    losses.push({
      year: s.year,
      source: s.source,
      openingId: s.openingId,
      currency: s.currency,
      amount: money(s.amount),
      remaining: lossRemaining(parts, fy.currency),
    });
  }

  const ratePercent = await param(c, 'corporate_tax_rate', fy.end_date);
  const offsetPercent = await param(c, 'tax_loss_offset_percent', fy.end_date);
  const carry = (
    await c.query<{ v: string; from: string; to: string | null }>(
      `SELECT value_numeric::text AS v, valid_from::text AS from, valid_to::text AS to
       FROM app.legal_parameter WHERE key = 'tax_loss_carry_years'`,
    )
  ).rows;
  const carryYears = (y: number) => {
    const d = `${y}-12-31`;
    const p = carry.find((r) => r.from <= d && (r.to === null || d <= r.to));
    if (!p) throw new Refused(`Липсва срокът за пренасяне на загуба за ${y} г.`);
    return Number(p.v);
  };
  const missingParams = [
    ratePercent ? null : 'ставка на корпоративния данък (corporate_tax_rate)',
    offsetPercent ? null : 'размер на приспадане на загуба (tax_loss_offset_percent)',
    carry.length ? null : 'срок за пренасяне на загуба (tax_loss_carry_years)',
  ].filter((x): x is string => x !== null);
  const calc =
    ratePercent && offsetPercent && carry.length
      ? corporateTax({
          year: fy.year,
          accountingResult,
          adjustments: lines,
          losses: losses.map((l) => ({ year: l.year, remaining: l.remaining })),
          carryYears,
          offsetPercent,
          ratePercent,
        })
      : null;

  const prev = (
    await c.query<{ year: number }>(
      `SELECT fy.year FROM app.fiscal_year fy
       WHERE fy.year = $1 AND NOT EXISTS (
         SELECT 1 FROM app.tax_return r WHERE r.fiscal_year_id = fy.id AND app.tax_return_is_live(r))`,
      [fy.year - 1],
    )
  ).rows[0];
  const hasOpening = openings.some((o) => o.loss_year === fy.year - 1);
  const live = returns.find((r) => r.year === fy.year);
  const last = returns.filter((r) => r.entry_id).at(-1);
  return {
    year: { id: fy.id, year: fy.year, endDate: fy.end_date, currency: fy.currency },
    december: dec,
    accountingResult,
    revenue,
    expense,
    markedAccounts: res.marked,
    lines,
    losses,
    params:
      ratePercent && offsetPercent && carry.length
        ? { ratePercent, offsetPercent, carryYears: carryYears(fy.year) }
        : null,
    missingParams,
    calc,
    assetsSkipped: assets?.skipped.length ?? 0,
    previousWithoutReturn: prev && !hasOpening ? prev.year : null,
    live: live
      ? {
          id: live.id,
          entryId: live.entry_id,
          number: live.number,
          taxResult: money(live.tax_result),
          taxAmount: money(live.tax_amount),
          lossDeducted: live.loss_deducted,
          stale:
            !calc ||
            money(live.accounting_result) !== accountingResult ||
            money(live.increases) !== calc.increases ||
            money(live.decreases) !== calc.decreases,
        }
      : null,
    laterYear: returns.find((r) => r.year > fy.year)?.year ?? null,
    defaults: {
      expenseAccountId: last?.expense_account_id ?? null,
      payableAccountId: last?.payable_account_id ?? null,
    },
  };
}

export async function corporateTaxState(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<CorporateTaxState | null> {
  const assets = await assetTaxYear(pool, tenant, periodId);
  return withTenant(pool, tenant, (c) => readState(c, periodId, assets));
}

type Fail = { ok: false; error: string };

function failure(err: unknown): Fail {
  if (err instanceof Refused) return { ok: false, error: err.message };
  if (err instanceof DatabaseError) {
    if (err.code === '42501') return { ok: false, error: 'Нямате право за това действие.' };
    if (err.code === '23503') return { ok: false, error: 'Сметката не е намерена.' };
    if (err.code === '23505' && err.constraint === 'tax_loss_opening_company_id_loss_year_key') {
      return { ok: false, error: 'За тази година вече има загуба.' };
    }
    if (['23514', '23505', '22023', '55000'].includes(err.code ?? '')) {
      return { ok: false, error: err.message };
    }
  }
  throw err;
}

async function fiscalYearOf(c: PoolClient, periodId: string) {
  const fy = (
    await c.query<{ id: string }>('SELECT fiscal_year_id AS id FROM app.period WHERE id = $1', [
      periodId,
    ])
  ).rows[0];
  if (!fy) throw new Refused('Периодът не е намерен.');
  return fy.id;
}

export type TaxAdjustmentInput = {
  direction: 'increase' | 'decrease';
  difference: 'permanent' | 'temporary' | 'other';
  amount: string;
  legalBasis: string;
  description: string;
};

export async function addTaxAdjustment(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  input: TaxAdjustmentInput,
): Promise<{ ok: true; id: string } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const fy = await fiscalYearOf(c, periodId);
      const id = one(
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.tax_adjustment (office_id, company_id, fiscal_year_id, direction, difference,
                                           amount, legal_basis, description)
           VALUES ($1, $2, $3, $4, $5, $6, $7, $8) RETURNING id`,
            [
              tenant.officeId,
              tenant.companyId,
              fy,
              input.direction,
              input.difference,
              input.amount,
              input.legalBasis,
              input.description,
            ],
          )
        ).rows,
      ).id;
      return { ok: true as const, id };
    });
  } catch (err) {
    return failure(err);
  }
}

export async function removeTaxAdjustment(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
): Promise<{ ok: true } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const r = await c.query('DELETE FROM app.tax_adjustment WHERE id = $1', [id]);
      if (!r.rowCount) throw new Refused('Редът не е намерен.');
      return { ok: true as const };
    });
  } catch (err) {
    return failure(err);
  }
}

export type OpeningLossInput = {
  year: number;
  amount: string;
  usedBefore: string;
  note: string;
};

/** A loss of a year before the system; its currency follows the year (BGN until 2025). */
export async function addOpeningLoss(
  pool: Pool,
  tenant: ReportTenant,
  input: OpeningLossInput,
): Promise<{ ok: true; id: string } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const inSystem = await c.query(
        `SELECT 1 FROM app.tax_return r JOIN app.fiscal_year fy ON fy.id = r.fiscal_year_id
         WHERE fy.year = $1 AND app.tax_return_is_live(r)`,
        [input.year],
      );
      if (inSystem.rowCount) {
        throw new Refused(`Загубата за ${input.year} г. идва от записания данъчен резултат.`);
      }
      const id = one(
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.tax_loss_opening (office_id, company_id, loss_year, currency, amount, used_before, note)
           VALUES ($1, $2, $3, $4, $5, $6, $7) RETURNING id`,
            [
              tenant.officeId,
              tenant.companyId,
              input.year,
              input.year <= 2025 ? 'BGN' : 'EUR',
              input.amount,
              input.usedBefore,
              input.note,
            ],
          )
        ).rows,
      ).id;
      return { ok: true as const, id };
    });
  } catch (err) {
    return failure(err);
  }
}

export async function removeOpeningLoss(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
): Promise<{ ok: true } | Fail> {
  try {
    return await withTenant(pool, tenant, async (c) => {
      const r = await c.query('DELETE FROM app.tax_loss_opening WHERE id = $1', [id]);
      if (!r.rowCount) throw new Refused('Загубата не е намерена.');
      return { ok: true as const };
    });
  } catch (err) {
    return failure(err);
  }
}

/**
 * Records the tax result of the year and, when the tax is not zero, posts it on the last
 * day of the year: Дт `expenseAccountId`, Кт `payableAccountId`.
 */
export async function postCorporateTax(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
  accounts: { expenseAccountId: string | null; payableAccountId: string | null },
): Promise<{ ok: true; number: number | null; tax: string; taxResult: string } | Fail> {
  try {
    const assets = await assetTaxYear(pool, tenant, periodId);
    return await withTenant(pool, tenant, async (c) => {
      await c.query('SELECT pg_advisory_xact_lock(hashtext($1), hashtext($2))', [
        'tax_return',
        tenant.companyId,
      ]);
      const st = await readState(c, periodId, assets);
      if (!st) throw new Refused('Периодът не е намерен.');
      if (st.live) {
        throw new Refused(
          `Данъчният резултат за ${st.year.year} г. вече е записан: първо го отменете.`,
        );
      }
      if (!st.calc) throw new Refused(`Липсват параметри: ${st.missingParams.join('; ')}.`);
      if (st.markedAccounts === 0) {
        throw new Refused(
          'Отбележете сметките за приходи и разходи на екрана „Годишно приключване“.',
        );
      }
      if (st.december.locked) {
        throw new Refused(`Декември ${st.year.year} е заключен: данъкът не се записва.`);
      }
      if (assets && assets.currency !== st.year.currency) {
        throw new Refused('Справката за амортизациите е в друга валута.');
      }
      const calc = st.calc;
      const taxed = !new Decimal(calc.tax).isZero();
      if (taxed && (!accounts.expenseAccountId || !accounts.payableAccountId)) {
        throw new Refused('Изберете сметките за разхода и за задължението за данък.');
      }
      if (taxed && accounts.expenseAccountId === accounts.payableAccountId) {
        throw new Refused('Сметките за разхода и за задължението трябва да са различни.');
      }
      let entryId: string | null = null;
      let number: number | null = null;
      if (taxed) {
        entryId = one(
          (
            await c.query<{ id: string }>(
              `INSERT INTO app.journal_entry (office_id, company_id, period_id, entry_date, description, created_by)
             VALUES ($1, $2, $3, $4, $5, $6) RETURNING id`,
              [
                tenant.officeId,
                tenant.companyId,
                st.december.id,
                st.year.endDate,
                `Корпоративен данък за ${st.year.year} г. (ЗКПО, чл. 20)`,
                tenant.userId,
              ],
            )
          ).rows,
        ).id;
        let n = 0;
        for (const [account, side] of [
          [accounts.expenseAccountId, 'D'],
          [accounts.payableAccountId, 'C'],
        ] as const) {
          await c.query(
            `INSERT INTO app.journal_line (office_id, company_id, entry_id, line_no, account_id, side, amount, description)
             VALUES ($1, $2, $3, $4, $5, $6, $7, 'Корпоративен данък')`,
            [tenant.officeId, tenant.companyId, entryId, ++n, account, side, calc.tax],
          );
        }
      }
      await c.query(
        `INSERT INTO app.tax_return (office_id, company_id, fiscal_year_id, accounting_result, increases,
                                     decreases, loss_deducted, tax_result, rate_percent, tax_amount,
                                     expense_account_id, payable_account_id, entry_id)
         VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10, $11, $12, $13)`,
        [
          tenant.officeId,
          tenant.companyId,
          st.year.id,
          st.accountingResult,
          calc.increases,
          calc.decreases,
          JSON.stringify(calc.lossDeducted),
          calc.taxResult,
          st.params?.ratePercent ?? '0',
          calc.tax,
          taxed ? accounts.expenseAccountId : null,
          taxed ? accounts.payableAccountId : null,
          entryId,
        ],
      );
      if (entryId) {
        number = one(
          (
            await c.query<{ number: number }>(
              `UPDATE app.journal_entry SET status = 'posted' WHERE id = $1 RETURNING number`,
              [entryId],
            )
          ).rows,
        ).number;
      }
      return { ok: true as const, number, tax: calc.tax, taxResult: calc.taxResult };
    });
  } catch (err) {
    return failure(err);
  }
}

/** Revokes the recorded tax result: its entry is reversed on the same day. */
export async function revokeCorporateTax(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<{ ok: true; number: number | null } | Fail> {
  try {
    const assets = await assetTaxYear(pool, tenant, periodId);
    return await withTenant(pool, tenant, async (c) => {
      const st = await readState(c, periodId, assets);
      if (!st) throw new Refused('Периодът не е намерен.');
      if (!st.live) throw new Refused(`Данъчният резултат за ${st.year.year} г. не е записан.`);
      if (st.laterYear !== null) {
        throw new Refused(
          `Има записан данъчен резултат за ${st.laterYear} г.: първо отменете него.`,
        );
      }
      if (st.december.locked) {
        throw new Refused(`Декември ${st.year.year} е заключен: отмяната не се записва.`);
      }
      let number: number | null = null;
      if (st.live.entryId) {
        const rev = (
          await c.query<{ id: string }>('SELECT app.reverse_entry($1, $2, $3) AS id', [
            st.live.entryId,
            st.year.endDate,
            `Отмяна: корпоративен данък за ${st.year.year} г.`,
          ])
        ).rows[0]?.id;
        number =
          (
            await c.query<{ number: number }>(
              'SELECT number FROM app.journal_entry WHERE id = $1',
              [rev],
            )
          ).rows[0]?.number ?? null;
      }
      await c.query('UPDATE app.tax_return SET revoked_at = now() WHERE id = $1', [st.live.id]);
      return { ok: true as const, number };
    });
  } catch (err) {
    return failure(err);
  }
}
