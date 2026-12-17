/**
 * The reports of the fixed asset register (Phase 5 step 9, ADR-0037). The same queries
 * feed the screens, the Excel/PDF files and the integration tests that reconcile the
 * register with the ledger (PROMPT.md 3.5).
 *   assetRegister: the assets at the end of a month: cost, depreciation the books hold
 *     (opening taken over + accruals posted), book value; and per account the register
 *     against the ledger balance of the 20x / 241x accounts.
 *   assetTaxYear: for the tax depreciable assets, the accounting depreciation posted in
 *     the year and the annual tax depreciation (ЗКПО чл. 54), with the disposals (чл. 66).
 */
import {
  convertBgnToEur,
  disposalTaxEffect,
  planInYear,
  postedAccumulated,
  type DisposalKind,
  type Money,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import type { Pool, PoolClient } from 'pg';
import { loadAssets, loadChanges, plansOf } from './fixed-assets';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

type Period = { id: string; year: number; month: number; endDate: string; currency: Money };

async function periodOf(c: PoolClient, periodId: string): Promise<Period | null> {
  const p = (
    await c.query<{ id: string; year: number; month: number; end_date: string; currency: Money }>(
      `SELECT p.id, fy.year, p.month, p.end_date::text, fy.ledger_currency::text AS currency
       FROM app.period p JOIN app.fiscal_year fy ON fy.id = p.fiscal_year_id WHERE p.id = $1`,
      [periodId],
    )
  ).rows[0];
  return p
    ? { id: p.id, year: p.year, month: p.month, endDate: p.end_date, currency: p.currency }
    : null;
}

/** Live accruals per asset and currency, of the periods ending in [from, to]. */
async function posted(
  c: PoolClient,
  from: string,
  to: string,
): Promise<Map<string, { bgn: string; eur: string }>> {
  const r = await c.query<{ asset_id: string; bgn: string; eur: string }>(
    `SELECT l.asset_id,
            coalesce(sum(l.amount) FILTER (WHERE l.currency = 'BGN'), 0)::text AS bgn,
            coalesce(sum(l.amount) FILTER (WHERE l.currency = 'EUR'), 0)::text AS eur
     FROM app.depreciation_line l
     JOIN app.depreciation_run r ON r.id = l.run_id
     JOIN app.period p ON p.id = r.period_id
     WHERE p.end_date BETWEEN $1 AND $2 AND app.depreciation_run_is_live(r.entry_id)
     GROUP BY l.asset_id`,
    [from, to],
  );
  return new Map(r.rows.map((x) => [x.asset_id, { bgn: x.bgn, eur: x.eur }]));
}

export type RegisterRow = {
  assetId: string;
  inventoryNo: string;
  name: string;
  groupName: string;
  putInUseDate: string | null;
  cost: string;
  /** In the books: opening taken over + accruals posted up to the date. */
  accumulated: string;
  bookValue: string;
  /** What the plan has up to the month and is not yet posted (missed accruals), or null. */
  unposted: string | null;
  assetAccount: string;
  depreciationAccount: string;
};

export type ReconciliationRow = {
  code: string;
  name: string;
  kind: 'asset' | 'depreciation';
  register: string;
  /** Debit balance for an asset account, credit balance for a depreciation account. */
  ledger: string;
  difference: string;
};

export type AssetRegisterReport = {
  period: Period;
  rows: RegisterRow[];
  total: { cost: string; accumulated: string; bookValue: string };
  reconciliation: ReconciliationRow[];
};

/** The register at the end of the month of `periodId`, reconciled with the ledger. */
export async function assetRegister(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<AssetRegisterReport | null> {
  return withTenant(pool, tenant, async (c) => {
    const period = await periodOf(c, periodId);
    if (!period) return null;
    const end = period.endDate;
    const assets = await loadAssets(c);
    const accounts = new Map(
      (
        await c.query<{
          id: string;
          asset_account_id: string;
          depreciation_account_id: string;
          a_code: string;
          d_code: string;
        }>(
          `SELECT f.id, f.asset_account_id, f.depreciation_account_id, a.code AS a_code, d.code AS d_code
           FROM app.fixed_asset f
           JOIN app.account a ON a.id = f.asset_account_id
           JOIN app.account d ON d.id = f.depreciation_account_id`,
        )
      ).rows.map((r) => [r.id, r]),
    );
    const changes = await loadChanges(c, null);
    const sums = await posted(c, '1900-01-01', end);
    const rows: RegisterRow[] = [];
    const byAccount = new Map<string, Decimal>(); // account id → register amount
    const add = (id: string, v: string) =>
      byAccount.set(id, (byAccount.get(id) ?? new Decimal(0)).plus(v));
    for (const a of assets) {
      if (a.acquisitionDate > end) continue;
      if (a.disposedOn !== null && a.disposedOn <= end) continue;
      const acct = accounts.get(a.id);
      if (!acct) continue;
      // The plan up to the end of the month: its values then, in the books' currency.
      const plans = await plansOf(c, a, changes.get(a.id) ?? [], end);
      const s = sums.get(a.id) ?? { bgn: '0', eur: '0' };
      const opening = a.opening && a.opening.date <= end ? a.opening : null;
      const accumulated = postedAccumulated({
        currency: period.currency,
        opening,
        postedBgn: s.bgn,
        postedEur: s.eur,
      });
      const cost = plans.accounting.end.cost;
      const unposted = new Decimal(plans.accounting.end.accumulated).minus(accumulated);
      rows.push({
        assetId: a.id,
        inventoryNo: a.inventoryNo,
        name: a.name,
        groupName: a.groupName,
        putInUseDate: a.putInUseDate,
        cost,
        accumulated,
        bookValue: new Decimal(cost).minus(accumulated).toFixed(2),
        // Before the date of an opening the plan says nothing about the books.
        unposted:
          unposted.isZero() || (a.opening !== null && opening === null)
            ? null
            : unposted.toFixed(2),
        assetAccount: acct.a_code,
        depreciationAccount: acct.d_code,
      });
      add(acct.asset_account_id, cost);
      add(acct.depreciation_account_id, accumulated);
    }
    // Every account of an asset, also of assets no longer in the register.
    const kinds = new Map<string, 'asset' | 'depreciation'>();
    for (const x of accounts.values()) {
      kinds.set(x.asset_account_id, 'asset');
      kinds.set(x.depreciation_account_id, 'depreciation');
    }
    const ledger = await c.query<{ id: string; code: string; name: string; dc: string }>(
      `SELECT a.id, a.code, a.name,
              coalesce((SELECT sum(CASE l.side WHEN 'D' THEN l.amount ELSE -l.amount END)
                          FROM app.journal_line l
                          JOIN app.journal_entry e ON e.id = l.entry_id AND e.status = 'posted'
                          JOIN app.period p ON p.id = e.period_id
                         WHERE l.account_id = a.id AND e.entry_date <= $2
                           AND p.fiscal_year_id = (SELECT fiscal_year_id FROM app.period WHERE id = $1)),
                       0)::text AS dc
       FROM app.account a WHERE a.id = ANY($3)`,
      [periodId, end, [...kinds.keys()]],
    );
    const reconciliation = ledger.rows
      .map((l): ReconciliationRow => {
        const kind = kinds.get(l.id) ?? 'asset';
        const balance = kind === 'asset' ? new Decimal(l.dc) : new Decimal(l.dc).negated();
        const register = byAccount.get(l.id) ?? new Decimal(0);
        return {
          code: l.code,
          name: l.name,
          kind,
          register: register.toFixed(2),
          ledger: balance.toFixed(2),
          difference: balance.minus(register).toFixed(2),
        };
      })
      .sort(
        (x, y) =>
          (x.kind === y.kind ? 0 : x.kind === 'asset' ? -1 : 1) ||
          x.code.localeCompare(y.code, 'bg', { numeric: true }),
      );
    const sum = (k: 'cost' | 'accumulated' | 'bookValue') =>
      rows.reduce((t, r) => t.plus(r[k]), new Decimal(0)).toFixed(2);
    return {
      period,
      rows,
      total: { cost: sum('cost'), accumulated: sum('accumulated'), bookValue: sum('bookValue') },
      reconciliation,
    };
  });
}

export type TaxYearRow = {
  assetId: string;
  inventoryNo: string;
  name: string;
  taxCategory: number;
  ratePercent: string;
  /** Accounting depreciation posted in the year: added back (ЗКПО чл. 54, ал. 2). */
  accounting: string;
  /** Annual tax depreciation of the year (incl. the чл. 59 reversal): deducted (ал. 1). */
  tax: string;
  /** чл. 66: book value written off in the year (ал. 1) and tax value (ал. 2). */
  disposalIncrease: string | null;
  disposalDecrease: string | null;
  shortageException: boolean;
  das: string;
  taxValue: string;
  /** Planned accounting depreciation of the year not posted (or posted beyond it), or null. */
  planDifference: string | null;
};

export type AssetTaxYearReport = {
  year: number;
  currency: Money;
  rows: TaxYearRow[];
  /** Not a tax depreciable asset or no tax plan: not in the table (with the reason). */
  skipped: { inventoryNo: string; name: string; reason: string }[];
  total: {
    accounting: string;
    tax: string;
    disposalIncrease: string;
    disposalDecrease: string;
  };
};

/** Accounting and tax depreciation of a year, for the ГДД (Phase 6). */
export async function assetTaxYear(
  pool: Pool,
  tenant: ReportTenant,
  periodId: string,
): Promise<AssetTaxYearReport | null> {
  return withTenant(pool, tenant, async (c) => {
    const period = await periodOf(c, periodId);
    if (!period) return null;
    const year = period.year;
    const from = `${year}-01-01`;
    const to = `${year}-12-31`;
    const assets = await loadAssets(c);
    const changes = await loadChanges(c, null);
    const inYear = await posted(c, from, to);
    const kinds = new Map(
      (
        await c.query<{ asset_id: string; kind: DisposalKind }>(
          `SELECT asset_id, kind FROM app.fixed_asset_disposal
           WHERE app.depreciation_run_is_live(entry_id)`,
        )
      ).rows.map((r) => [r.asset_id, r.kind]),
    );
    const rows: TaxYearRow[] = [];
    const skipped: AssetTaxYearReport['skipped'] = [];
    for (const a of assets) {
      if (a.acquisitionDate > to) continue;
      if (a.taxCategory === null) {
        // Not under chapter 10 of ЗКПО: its depreciation is not adjusted.
        continue;
      }
      const plans = await plansOf(c, a, changes.get(a.id) ?? [], a.disposedOn);
      if (!plans.tax.ok) {
        skipped.push({ inventoryNo: a.inventoryNo, name: a.name, reason: plans.tax.reason });
        continue;
      }
      const t = plans.tax.plan.years.find((y) => y.year === year);
      const writeOff = plans.tax.plan.writeOff;
      const disposedInYear = a.disposedOn !== null && a.disposedOn.startsWith(String(year));
      const p = inYear.get(a.id);
      const accounting = new Decimal(p ? (period.currency === 'BGN' ? p.bgn : p.eur) : '0');
      if (!t && !disposedInYear && writeOff?.year !== year && accounting.isZero()) continue;
      const effect =
        disposedInYear || writeOff?.year === year
          ? disposalTaxEffect({
              kind: kinds.get(a.id) ?? 'sale',
              bookValue: plans.accounting.end.bookValue,
              taxValue: writeOff?.taxValue ?? '0.00',
            })
          : null;
      const planned = new Decimal(planInYear(plans.accounting, year));
      const diff = planned.minus(accounting);
      const last = plans.tax.plan.years.filter((y) => y.year <= year).at(-1);
      const costIn = a.currency === period.currency ? a.cost : convertBgnToEur(a.cost).toFixed(2);
      rows.push({
        assetId: a.id,
        inventoryNo: a.inventoryNo,
        name: a.name,
        taxCategory: a.taxCategory,
        ratePercent: t?.ratePercent ?? plans.tax.ratePercent,
        accounting: accounting.toFixed(2),
        tax: t?.amount ?? '0.00',
        disposalIncrease: effect && disposedInYear ? effect.increase : null,
        disposalDecrease: effect && writeOff?.year === year ? effect.decrease : null,
        shortageException: effect?.shortageException ?? false,
        das: last?.das ?? costIn,
        taxValue: last?.taxValue ?? costIn,
        // Opening in the middle of the year: the old program's months are not in the plan.
        planDifference: diff.isZero() ? null : diff.toFixed(2),
      });
    }
    const sum = (k: 'accounting' | 'tax' | 'disposalIncrease' | 'disposalDecrease') =>
      rows.reduce((s, r) => s.plus(r[k] ?? '0'), new Decimal(0)).toFixed(2);
    return {
      year,
      currency: period.currency,
      rows,
      skipped,
      total: {
        accounting: sum('accounting'),
        tax: sum('tax'),
        disposalIncrease: sum('disposalIncrease'),
        disposalDecrease: sum('disposalDecrease'),
      },
    };
  });
}
