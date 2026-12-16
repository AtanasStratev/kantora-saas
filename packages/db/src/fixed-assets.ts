/**
 * The fixed asset register (migration 20261218100000, ADR-0031). The asset takes its
 * accounts from its group in the database; the cost is in the books' currency of the
 * acquisition year; a tax category needs the value threshold of ЗКПО чл. 50–51.
 */
import {
  bookCurrencyOn,
  reachesTaxThreshold,
  type AssetKind,
  type TaxCategory,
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
  document: string | null;
  counterparty_id: string | null;
  counterparty_name: string | null;
  asset_label: string;
  depreciation_label: string;
  expense_label: string;
};

const SELECT = `
  SELECT f.id, f.inventory_no, f.name, f.group_id, g.name AS group_name, g.kind,
         f.acquisition_date::text, f.put_in_use_date::text, f.cost::text, f.currency::text,
         f.residual_value::text, f.useful_life_months, f.tax_category, f.document,
         f.counterparty_id, cp.name AS counterparty_name,
         a.code || ' ' || a.name AS asset_label,
         d.code || ' ' || d.name AS depreciation_label,
         e.code || ' ' || e.name AS expense_label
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
    document: r.document,
    counterpartyId: r.counterparty_id,
    counterpartyName: r.counterparty_name,
    assetAccountLabel: r.asset_label,
    depreciationAccountLabel: r.depreciation_label,
    expenseAccountLabel: r.expense_label,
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
async function taxThresholdError(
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
  return ok
    ? null
    : 'Стойността е под прага за данъчен амортизируем актив (ЗКПО, чл. 50–51). Изберете „без категория“.';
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
    if (e.code === '23514' && e.message.includes('неактивна')) {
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
      const t = await taxThresholdError(c, input, currency);
      if (t) return { ok: false, error: t };
      const id = (
        await c.query<{ id: string }>(
          `INSERT INTO app.fixed_asset (office_id, company_id, inventory_no, name, group_id,
             asset_account_id, depreciation_account_id, expense_account_id,
             acquisition_date, put_in_use_date, cost, currency, residual_value,
             useful_life_months, tax_category, document, counterparty_id)
           SELECT $1, $2, $3, $4, g.id, g.asset_account_id, g.depreciation_account_id,
                  g.expense_account_id, $6, $7, $8, $9, $10, $11, $12, $13, $14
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
 * Corrects an asset. Until depreciation is posted (step 5) every field may change; a change
 * of group takes the new group's accounts.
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
      const t = await taxThresholdError(c, input, currency);
      if (t) return { ok: false, error: t };
      const n =
        (
          await c.query(
            `UPDATE app.fixed_asset SET inventory_no = $2, name = $3, group_id = $4,
               acquisition_date = $5, put_in_use_date = $6, cost = $7, currency = $8,
               residual_value = $9, useful_life_months = $10, tax_category = $11,
               document = $12, counterparty_id = $13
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
            ],
          )
        ).rowCount ?? 0;
      return n === 1 ? { ok: true, id } : { ok: false, error: 'Активът не е намерен.' };
    });
  } catch (e) {
    return mapError(e);
  }
}
