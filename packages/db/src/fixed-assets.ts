/**
 * The fixed asset register (migration 20261218100000, ADR-0031). The asset takes its
 * accounts from its group in the database; the cost is in the books' currency of the
 * acquisition year; a tax category needs the value threshold of ЗКПО чл. 50–51.
 */
import {
  accountingPlan,
  bookCurrencyOn,
  reachesTaxThreshold,
  taxPlan,
  type AccountingPlan,
  type AssetKind,
  type TaxBasis,
  type TaxCategory,
  type TaxPlan,
} from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError, type PoolClient } from 'pg';
import type { Pool } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

export type FixedAssetInput = {
  inventoryNo: string;
  name: string;
  groupId: string;
  acquisitionDate: string;
  putInUseDate: string | null;
  cost: string;
  residualValue: string;
  usefulLifeMonths: number;
  taxCategory: TaxCategory | null;
  taxBasis: TaxBasis;
  /** Percent; null = the maximum for the category and basis. */
  taxRate: string | null;
  document: string | null;
  counterpartyId: string | null;
};

export type FixedAsset = FixedAssetInput & {
  id: string;
  currency: 'BGN' | 'EUR';
  groupName: string;
  kind: AssetKind;
  assetAccountLabel: string;
  depreciationAccountLabel: string;
  expenseAccountLabel: string;
  counterpartyName: string | null;
  /** Has a live depreciation accrual: group, dates, values and life are locked (ADR-0033). */
  accrued: boolean;
};

type Outcome = { ok: true; id: string } | { ok: false; error: string };

type Row = {
  id: string;
  inventory_no: string;
  name: string;
  group_id: string;
  group_name: string;
  kind: AssetKind;
  acquisition_date: string;
  put_in_use_date: string | null;
  cost: string;
  currency: 'BGN' | 'EUR';
  residual_value: string;
  useful_life_months: number;
  tax_category: number | null;
  tax_basis: TaxBasis;
  tax_rate: string | null;
  document: string | null;
  counterparty_id: string | null;
  counterparty_name: string | null;
  asset_label: string;
  depreciation_label: string;
  expense_label: string;
  accrued: boolean;
};

const SELECT = `
  SELECT f.id, f.inventory_no, f.name, f.group_id, g.name AS group_name, g.kind,
         f.acquisition_date::text, f.put_in_use_date::text, f.cost::text, f.currency::text,
         f.residual_value::text, f.useful_life_months, f.tax_category, f.tax_basis,
         f.tax_rate::text, f.document,
         f.counterparty_id, cp.name AS counterparty_name,
         a.code || ' ' || a.name AS asset_label,
         d.code || ' ' || d.name AS depreciation_label,
         e.code || ' ' || e.name AS expense_label,
         EXISTS (SELECT 1 FROM app.depreciation_line dl
                 JOIN app.depreciation_run dr ON dr.id = dl.run_id
                 WHERE dl.asset_id = f.id
                   AND NOT EXISTS (SELECT 1 FROM app.journal_entry x
                                   WHERE x.reverses_entry_id = dr.entry_id)) AS accrued
  FROM app.fixed_asset f
  JOIN app.asset_group g ON g.id = f.group_id
  JOIN app.account a ON a.id = f.asset_account_id
  JOIN app.account d ON d.id = f.depreciation_account_id
  JOIN app.account e ON e.id = f.expense_account_id
  LEFT JOIN app.counterparty cp ON cp.id = f.counterparty_id`;

function toAsset(r: Row): FixedAsset {
  return {
    id: r.id,
    inventoryNo: r.inventory_no,
    name: r.name,
    groupId: r.group_id,
    groupName: r.group_name,
    kind: r.kind,
    acquisitionDate: r.acquisition_date,
    putInUseDate: r.put_in_use_date,
    cost: r.cost,
    currency: r.currency,
    residualValue: r.residual_value,
    usefulLifeMonths: r.useful_life_months,
    taxCategory: r.tax_category as TaxCategory | null,
    taxBasis: r.tax_basis,
    taxRate: r.tax_rate === null ? null : new Decimal(r.tax_rate).toString(),
    document: r.document,
    counterpartyId: r.counterparty_id,
    counterpartyName: r.counterparty_name,
    assetAccountLabel: r.asset_label,
    depreciationAccountLabel: r.depreciation_label,
    expenseAccountLabel: r.expense_label,
    accrued: r.accrued,
  };
}

/** The register, by inventory number (numbers sort as numbers where they are numbers). */
export async function fixedAssets(
  pool: Pool,
  tenant: ReportTenant,
  filter: { groupId?: string | undefined } = {},
): Promise<FixedAsset[]> {
  return withTenant(pool, tenant, async (c) =>
    (
      await c.query<Row>(
        `${SELECT}
         WHERE ($1::uuid IS NULL OR f.group_id = $1)
         ORDER BY length(f.inventory_no), f.inventory_no`,
        [filter.groupId ?? null],
      )
    ).rows.map(toAsset),
  );
}

export async function fixedAsset(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
): Promise<FixedAsset | null> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<Row>(`${SELECT} WHERE f.id = $1`, [id]);
    return r.rows[0] ? toAsset(r.rows[0]) : null;
  });
}

/** The next free number after the largest all-digit inventory number ("1" if none). */
export async function nextInventoryNo(pool: Pool, tenant: ReportTenant): Promise<string> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{ n: string | null }>(
      `SELECT max(inventory_no::numeric)::text AS n FROM app.fixed_asset WHERE inventory_no ~ '^[0-9]{1,18}$'`,
    );
    return r.rows[0]?.n ? new Decimal(r.rows[0].n).plus(1).toFixed(0) : '1';
  });
}

/** ЗКПО чл. 50–51: the threshold check for an asset with a tax category. */
async function taxError(
  c: PoolClient,
  input: FixedAssetInput,
  currency: 'BGN' | 'EUR',
): Promise<string | null> {
  if (input.taxCategory === null) return null;
  const legal = await c.query<{ key: string; v: string }>(
    `SELECT key, value_numeric::text AS v FROM app.legal_parameter
     WHERE key IN ('tax_asset_threshold_bgn', 'tax_asset_threshold_eur')
       AND valid_from <= $1::date AND (valid_to IS NULL OR $1::date <= valid_to)`,
    [input.acquisitionDate],
  );
  const p = legal.rows[0];
  if (!p) {
    return 'За датата на придобиване няма праг по ЗКПО в параметрите. Изберете „без категория“ или се обърнете към поддръжката.';
  }
  const policy = await c.query<{ t: string | null }>(
    `SELECT materiality_threshold::text AS t FROM app.asset_setting`,
  );
  const ok = reachesTaxThreshold({
    cost: input.cost,
    currency,
    legal: { value: p.v, currency: p.key.endsWith('_bgn') ? 'BGN' : 'EUR' },
    policyEur: policy.rows[0]?.t ?? null,
  });
  if (!ok) {
    return 'Стойността е под прага за данъчен амортизируем актив (ЗКПО, чл. 50–51). Изберете „без категория“.';
  }
  const max = await maxTaxRate(c, input);
  if ('error' in max) return max.error;
  if (input.taxRate !== null && !withinMax(input.taxRate, max)) {
    return `Нормата е над максималната по ЗКПО, чл. 55 (${max.label} %).`;
  }
  return null;
}

type MaxRate = {
  percent: Decimal;
  fraction?: { numerator: number; denominator: number };
  label: string;
};

/** "33.3333" ≤ 100/3 is compared as 33.3333 × 3 ≤ 100, without rounding the fraction. */
function withinMax(rate: string, max: MaxRate): boolean {
  const r = new Decimal(rate);
  return max.fraction
    ? r.times(max.fraction.denominator).lte(max.fraction.numerator)
    : r.lte(max.percent);
}

const BASIS_KEY: Record<TaxBasis, ((c: TaxCategory) => string) | null> = {
  standard: (c) => (c === 6 ? 'tax_depreciation_norm_cat6_max' : `tax_depreciation_norm_cat${c}`),
  initial_investment: () => 'tax_depreciation_norm_cat2_initial_investment',
  listed_software: () => 'tax_depreciation_norm_cat4_listed_software',
  electric_car: () => 'tax_depreciation_norm_cat5_electric',
};

/**
 * The maximum norm of ЗКПО чл. 55 for the asset, from legal_parameter. The electric car
 * norm (ал. 8, § 16 ПЗР) is by acquisition date; the others by the date of use.
 */
async function maxTaxRate(
  c: PoolClient,
  a: Pick<FixedAssetInput, 'taxCategory' | 'taxBasis' | 'acquisitionDate' | 'putInUseDate'>,
): Promise<MaxRate | { error: string }> {
  if (a.taxCategory === null) return { error: 'Активът няма данъчна категория.' };
  const key = BASIS_KEY[a.taxBasis]?.(a.taxCategory);
  if (!key) return { error: 'Неизвестно основание за нормата.' };
  const on =
    a.taxBasis === 'electric_car' ? a.acquisitionDate : (a.putInUseDate ?? a.acquisitionDate);
  const r = await c.query<{
    v: string | null;
    j: { numerator: number; denominator: number } | null;
  }>(
    `SELECT value_numeric::text AS v, value_json AS j FROM app.legal_parameter
     WHERE key = $1 AND valid_from <= $2::date AND (valid_to IS NULL OR $2::date <= valid_to)`,
    [key, on],
  );
  const p = r.rows[0];
  if (!p) {
    return {
      error:
        a.taxBasis === 'electric_car'
          ? 'Нормата до 50 % за електромобили е за придобитите от 01.01.2026 г. (ЗКПО, чл. 55, ал. 8).'
          : 'За тази дата няма норма по ЗКПО в параметрите.',
    };
  }
  if (p.j) {
    const percent = new Decimal(p.j.numerator).dividedBy(p.j.denominator);
    return { percent, fraction: p.j, label: `${p.j.numerator}/${p.j.denominator}` };
  }
  return { percent: new Decimal(p.v ?? '0'), label: new Decimal(p.v ?? '0').toString() };
}

function validate(input: FixedAssetInput): string | null {
  const cost = new Decimal(input.cost);
  const residual = new Decimal(input.residualValue);
  if (!cost.gt(0)) return 'Отчетната стойност трябва да е положителна.';
  if (cost.decimalPlaces() > 2 || residual.decimalPlaces() > 2) {
    return 'Сумите са с най-много два знака след запетаята.';
  }
  if (residual.lt(0) || residual.gte(cost)) {
    return 'Остатъчната стойност трябва да е по-малка от отчетната.';
  }
  if (input.putInUseDate !== null && input.putInUseDate < input.acquisitionDate) {
    return 'Въвеждането в употреба не може да е преди придобиването.';
  }
  return null;
}

function mapError(e: unknown): { ok: false; error: string } {
  if (e instanceof DatabaseError) {
    if (e.code === '23505') return { ok: false, error: 'Този инвентарен номер вече е зает.' };
    if (
      e.code === '23514' &&
      (e.message.includes('неактивна') || e.message.includes('начислена амортизация'))
    ) {
      return { ok: false, error: e.message };
    }
    if (e.code === '23503') return { ok: false, error: 'Групата или контрагентът не са намерени.' };
    if (e.code === '42501') return { ok: false, error: 'Нямате право да въвеждате активи.' };
  }
  throw e;
}

export async function createFixedAsset(
  pool: Pool,
  tenant: ReportTenant,
  input: FixedAssetInput,
): Promise<Outcome> {
  const invalid = validate(input);
  if (invalid) return { ok: false, error: invalid };
  const currency = bookCurrencyOn(input.acquisitionDate);
  try {
    return await withTenant(pool, tenant, async (c) => {
      const t = await taxError(c, input, currency);
      if (t) return { ok: false, error: t };
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO app.fixed_asset (office_id, company_id, inventory_no, name, group_id,
             asset_account_id, depreciation_account_id, expense_account_id,
             acquisition_date, put_in_use_date, cost, currency, residual_value,
             useful_life_months, tax_category, document, counterparty_id, tax_basis, tax_rate)
           SELECT $1, $2, $3, $4, g.id, g.asset_account_id, g.depreciation_account_id,
                  g.expense_account_id, $6, $7, $8, $9, $10, $11, $12, $13, $14, $15, $16
           FROM app.asset_group g WHERE g.id = $5
           RETURNING id`,
          [
            tenant.officeId,
            tenant.companyId,
            input.inventoryNo.trim(),
            input.name.trim(),
            input.groupId,
            input.acquisitionDate,
            input.putInUseDate,
            input.cost,
            currency,
            input.residualValue,
            input.usefulLifeMonths,
            input.taxCategory,
            input.document?.trim() || null,
            input.counterpartyId,
            input.taxBasis,
            input.taxRate,
          ],
        )
      ).rows[0]?.id;
      return id ? { ok: true, id } : { ok: false, error: 'Групата не е намерена.' };
    });
  } catch (e) {
    return mapError(e);
  }
}

/**
 * Corrects an asset. A change of group takes the new group's accounts. Once depreciation
 * is accrued (ADR-0033) the database keeps the group, dates, values and useful life.
 */
export async function updateFixedAsset(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
  input: FixedAssetInput,
): Promise<Outcome> {
  const invalid = validate(input);
  if (invalid) return { ok: false, error: invalid };
  const currency = bookCurrencyOn(input.acquisitionDate);
  try {
    return await withTenant(pool, tenant, async (c) => {
      const t = await taxError(c, input, currency);
      if (t) return { ok: false, error: t };
      const n =
        (
          await c.query(
            `UPDATE app.fixed_asset SET inventory_no = $2, name = $3, group_id = $4,
               acquisition_date = $5, put_in_use_date = $6, cost = $7, currency = $8,
               residual_value = $9, useful_life_months = $10, tax_category = $11,
               document = $12, counterparty_id = $13, tax_basis = $14, tax_rate = $15
             WHERE id = $1`,
            [
              id,
              input.inventoryNo.trim(),
              input.name.trim(),
              input.groupId,
              input.acquisitionDate,
              input.putInUseDate,
              input.cost,
              currency,
              input.residualValue,
              input.usefulLifeMonths,
              input.taxCategory,
              input.document?.trim() || null,
              input.counterpartyId,
              input.taxBasis,
              input.taxRate,
            ],
          )
        ).rowCount ?? 0;
      return n === 1 ? { ok: true, id } : { ok: false, error: 'Активът не е намерен.' };
    });
  } catch (e) {
    return mapError(e);
  }
}

export type AssetPlans = {
  asset: FixedAsset;
  accounting: AccountingPlan;
  tax:
    | {
        ok: true;
        plan: TaxPlan;
        ratePercent: string;
        isMax: boolean;
        start: 'same_month' | 'next_month';
      }
    | { ok: false; reason: string };
};

/** Both plans of an asset; the tax plan only with a category and the policy's start month. */
export async function assetPlans(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
): Promise<AssetPlans | null> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<Row>(`${SELECT} WHERE f.id = $1`, [id]);
    if (!r.rows[0]) return null;
    const asset = toAsset(r.rows[0]);
    const accounting = accountingPlan(asset);
    if (asset.taxCategory === null) {
      return {
        asset,
        accounting,
        tax: { ok: false, reason: 'Активът не е данъчен амортизируем (без категория).' },
      };
    }
    const policy = await c.query<{ tax_start: 'same_month' | 'next_month' | null }>(
      'SELECT tax_start FROM app.asset_setting',
    );
    const start = policy.rows[0]?.tax_start ?? null;
    if (start === null) {
      return {
        asset,
        accounting,
        tax: {
          ok: false,
          reason: 'Изберете началото на данъчната амортизация в „ДМА: настройки“.',
        },
      };
    }
    const max = await maxTaxRate(c, asset);
    if ('error' in max) return { asset, accounting, tax: { ok: false, reason: max.error } };
    // The maximum of category VI is a fraction: it is never used unrounded as a rate.
    const ratePercent = asset.taxRate ?? max.percent.toString();
    return {
      asset,
      accounting,
      tax: {
        ok: true,
        plan: taxPlan({ ...asset, taxStart: start, ratePercent }),
        ratePercent,
        isMax: asset.taxRate === null,
        start,
      },
    };
  });
}
