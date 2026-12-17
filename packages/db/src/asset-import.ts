/**
 * Import of assets taken over from another program (migration 20261220110000, ADR-0036).
 * Every asset of the file is checked as the register checks a new asset (group, dates,
 * values, threshold, norm, inventory number), plus the accumulated depreciation at the
 * opening date. ONE transaction: the preview runs the same code and rolls back, so what
 * the preview says is what the import does; nothing is written while there is an issue.
 * Nothing is posted: the account balances come with the opening balances of the books.
 */
import {
  bookCurrencyOn,
  convertBgnToEur,
  type ImportedAsset,
  type ImportIssue,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type Pool, type PoolClient } from 'pg';
import { taxError, validateAsset, type FixedAssetInput } from './fixed-assets';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

export type AssetImportSummary = {
  assets: number;
  /** Cost and opening accumulated depreciation by currency of the cost. */
  totals: { currency: 'BGN' | 'EUR'; cost: string; accumulated: string }[];
};
export type AssetImportResult =
  | { ok: true; committed: boolean; summary: AssetImportSummary }
  | { ok: false; issues: ImportIssue[]; summary: AssetImportSummary };

class Rollback extends Error {}

type Group = {
  id: string;
  name: string;
  tax_category: number | null;
  useful_life_months: number | null;
  is_active: boolean;
};

const SHEET = 'Активи';
const isMonthEnd = (d: string) => {
  const next = new Date(`${d}T00:00:00Z`);
  next.setUTCDate(next.getUTCDate() + 1);
  return next.getUTCDate() === 1;
};

/** The checks of one asset that need no insert; null when it can be inserted. */
async function check(
  c: PoolClient,
  a: ImportedAsset,
  g: Group | undefined,
  openingDate: string,
): Promise<{ error: string } | { input: FixedAssetInput; opening: boolean }> {
  if (!g) return { error: `Няма група „${a.group}“ в „ДМА: настройки“.` };
  if (!g.is_active) return { error: `Групата „${a.group}“ е неактивна.` };
  const life = a.usefulLifeMonths ?? g.useful_life_months;
  if (life === null) {
    return { error: 'Въведете полезен живот: групата няма полезен живот по подразбиране.' };
  }
  const taxCategory = a.taxCategory === 'group' ? g.tax_category : a.taxCategory;
  const input: FixedAssetInput = {
    inventoryNo: a.inventoryNo,
    name: a.name,
    groupId: g.id,
    acquisitionDate: a.acquisitionDate,
    putInUseDate: a.putInUseDate,
    cost: a.cost,
    residualValue: a.residualValue,
    usefulLifeMonths: life,
    taxCategory: taxCategory as FixedAssetInput['taxCategory'],
    taxBasis: 'standard',
    taxRate: taxCategory === null ? null : a.taxRate,
    document: a.document,
    counterpartyId: null,
  };
  const invalid = validateAsset(input);
  if (invalid) return { error: invalid };
  const currency = bookCurrencyOn(a.acquisitionDate);
  const t = await taxError(c, input, currency);
  if (t) return { error: t };

  const inUse = a.putInUseDate !== null && a.putInUseDate <= openingDate;
  if (!inUse) {
    if (a.accumulated !== null || a.taxAccumulated !== null) {
      return {
        error:
          'Активът е въведен в употреба след датата на вноса: натрупана амортизация няма (оставете колоните празни).',
      };
    }
    if (a.acquisitionDate > openingDate) {
      return { error: 'Активът е придобит след датата на вноса: въведете го в регистъра.' };
    }
    return { input, opening: false };
  }
  if (a.accumulated === null) {
    return { error: 'Въведете натрупаната амортизация към датата на вноса (може 0).' };
  }
  if (taxCategory !== null && a.taxAccumulated === null) {
    return { error: 'Въведете натрупаната данъчна амортизация към датата на вноса (може 0).' };
  }
  // The opening values are in the books' currency of the opening date.
  const era = bookCurrencyOn(openingDate);
  const inEra = (v: string) => (currency === era ? new Decimal(v) : convertBgnToEur(v));
  if (new Decimal(a.accumulated).gt(inEra(a.cost).minus(inEra(a.residualValue)))) {
    return { error: 'Натрупаната амортизация е над отчетната стойност без остатъчната.' };
  }
  if (a.taxAccumulated !== null && new Decimal(a.taxAccumulated).gt(inEra(a.cost))) {
    return { error: 'Натрупаната данъчна амортизация е над отчетната стойност.' };
  }
  return { input, opening: true };
}

export async function importFixedAssets(
  pool: Pool,
  tenant: ReportTenant,
  assets: readonly ImportedAsset[],
  opts: { openingDate: string; commit: boolean },
): Promise<AssetImportResult> {
  const issues: ImportIssue[] = [];
  const totals = new Map<'BGN' | 'EUR', { cost: Decimal; accumulated: Decimal }>();
  const summary = (): AssetImportSummary => ({
    assets: assets.length,
    totals: [...totals].map(([currency, t]) => ({
      currency,
      cost: t.cost.toFixed(2),
      accumulated: t.accumulated.toFixed(2),
    })),
  });
  if (!isMonthEnd(opts.openingDate)) {
    return {
      ok: false,
      issues: [{ sheet: SHEET, row: 0, message: 'Датата на вноса е последният ден на месец.' }],
      summary: summary(),
    };
  }
  const era = bookCurrencyOn(opts.openingDate);
  try {
    await withTenant(pool, tenant, async (c) => {
      const groups = new Map(
        (
          await c.query<Group>(
            'SELECT id, name, tax_category, useful_life_months, is_active FROM app.asset_group',
          )
        ).rows.map((g) => [g.name.trim().toLowerCase(), g]),
      );
      for (const a of assets) {
        const r = await check(c, a, groups.get(a.group.trim().toLowerCase()), opts.openingDate);
        if ('error' in r) {
          issues.push({ sheet: SHEET, row: a.row, message: r.error });
          continue;
        }
        const i = r.input;
        const currency = bookCurrencyOn(i.acquisitionDate);
        await c.query('SAVEPOINT asset');
        try {
          await c.query(
            `INSERT INTO app.fixed_asset (office_id, company_id, inventory_no, name, group_id,
               asset_account_id, depreciation_account_id, expense_account_id,
               acquisition_date, put_in_use_date, cost, currency, residual_value,
               useful_life_months, tax_category, document, tax_basis, tax_rate,
               opening_date, opening_currency, opening_accumulated, opening_tax_accumulated)
             SELECT $1, $2, $3, $4, g.id, g.asset_account_id, g.depreciation_account_id,
                    g.expense_account_id, $6, $7, $8, $9, $10, $11, $12, $13, 'standard', $14,
                    $15, $16, $17, $18
             FROM app.asset_group g WHERE g.id = $5`,
            [
              tenant.officeId,
              tenant.companyId,
              i.inventoryNo.trim(),
              i.name.trim(),
              i.groupId,
              i.acquisitionDate,
              i.putInUseDate,
              i.cost,
              currency,
              i.residualValue,
              i.usefulLifeMonths,
              i.taxCategory,
              i.document?.trim() || null,
              i.taxRate,
              r.opening ? opts.openingDate : null,
              r.opening ? era : null,
              r.opening ? a.accumulated : null,
              r.opening ? (a.taxAccumulated ?? (i.taxCategory === null ? null : '0')) : null,
            ],
          );
          await c.query('RELEASE SAVEPOINT asset');
          const t = totals.get(currency) ?? { cost: new Decimal(0), accumulated: new Decimal(0) };
          t.cost = t.cost.plus(i.cost);
          if (r.opening && a.accumulated) t.accumulated = t.accumulated.plus(a.accumulated);
          totals.set(currency, t);
        } catch (err) {
          await c.query('ROLLBACK TO SAVEPOINT asset');
          if (err instanceof DatabaseError && err.code === '23505') {
            issues.push({
              sheet: SHEET,
              row: a.row,
              message: `Инвентарният номер „${a.inventoryNo}“ вече е зает в регистъра.`,
            });
          } else if (err instanceof DatabaseError && ['23514', '23503'].includes(err.code ?? '')) {
            issues.push({
              sheet: SHEET,
              row: a.row,
              message: 'Данните на актива не са допустими.',
            });
          } else throw err;
        }
      }
      if (issues.length > 0 || !opts.commit) throw new Rollback();
    });
  } catch (err) {
    if (!(err instanceof Rollback)) {
      if (err instanceof DatabaseError && err.code === '42501') {
        return {
          ok: false,
          issues: [{ sheet: SHEET, row: 0, message: 'Нямате право да въвеждате активи.' }],
          summary: summary(),
        };
      }
      throw err;
    }
  }
  if (issues.length > 0) return { ok: false, issues, summary: summary() };
  return { ok: true, committed: opts.commit, summary: summary() };
}
