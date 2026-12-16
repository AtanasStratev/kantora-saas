/**
 * Fixed assets: settings (migration 20261217120000, ADR-0030). Asset groups with their
 * accounts and defaults; the company's asset policy (materiality threshold, start of tax
 * depreciation, account for disposals).
 */
import type { AssetKind, TaxCategory, TaxStart } from '@kantora/domain';
import Decimal from 'decimal.js';
import { DatabaseError } from 'pg';
import type { Pool } from 'pg';
import type { ReportTenant } from './reports';
import { withTenant } from './tenant';

export type AssetGroup = {
  id: string;
  name: string;
  kind: AssetKind;
  assetAccountId: string;
  assetAccountLabel: string;
  depreciationAccountId: string;
  depreciationAccountLabel: string;
  expenseAccountId: string;
  expenseAccountLabel: string;
  taxCategory: TaxCategory | null;
  usefulLifeMonths: number | null;
  isActive: boolean;
};

export type AssetGroupInput = {
  name: string;
  kind: AssetKind;
  assetAccountId: string;
  depreciationAccountId: string;
  expenseAccountId: string;
  taxCategory: TaxCategory | null;
  usefulLifeMonths: number | null;
};

type Outcome = { ok: true; id: string } | { ok: false; error: string };

export async function assetGroups(pool: Pool, tenant: ReportTenant): Promise<AssetGroup[]> {
  return withTenant(pool, tenant, async (c) =>
    (
      await c.query<{
        id: string;
        name: string;
        kind: AssetKind;
        asset_account_id: string;
        asset_label: string;
        depreciation_account_id: string;
        depreciation_label: string;
        expense_account_id: string;
        expense_label: string;
        tax_category: number | null;
        useful_life_months: number | null;
        is_active: boolean;
      }>(
        `SELECT g.id, g.name, g.kind,
                g.asset_account_id, a.code || ' ' || a.name AS asset_label,
                g.depreciation_account_id, d.code || ' ' || d.name AS depreciation_label,
                g.expense_account_id, e.code || ' ' || e.name AS expense_label,
                g.tax_category, g.useful_life_months, g.is_active
         FROM app.asset_group g
         JOIN app.account a ON a.id = g.asset_account_id
         JOIN app.account d ON d.id = g.depreciation_account_id
         JOIN app.account e ON e.id = g.expense_account_id
         ORDER BY g.is_active DESC, a.code, g.name`,
      )
    ).rows.map((g) => ({
      id: g.id,
      name: g.name,
      kind: g.kind,
      assetAccountId: g.asset_account_id,
      assetAccountLabel: g.asset_label,
      depreciationAccountId: g.depreciation_account_id,
      depreciationAccountLabel: g.depreciation_label,
      expenseAccountId: g.expense_account_id,
      expenseAccountLabel: g.expense_label,
      taxCategory: g.tax_category as TaxCategory | null,
      usefulLifeMonths: g.useful_life_months,
      isActive: g.is_active,
    })),
  );
}

function mapError(e: unknown): { ok: false; error: string } {
  if (e instanceof DatabaseError) {
    if (e.code === '23505') return { ok: false, error: 'Вече има група с това наименование.' };
    if (e.code === '23514') {
      return {
        ok: false,
        error: 'Сметките на актива, амортизацията и разхода трябва да са различни.',
      };
    }
    if (e.code === '23503') return { ok: false, error: 'Сметката не е от сметкоплана на фирмата.' };
    if (e.code === '42501')
      return { ok: false, error: 'Нямате право да променяте настройките на ДМА.' };
  }
  throw e;
}

export async function createAssetGroup(
  pool: Pool,
  tenant: ReportTenant,
  input: AssetGroupInput,
): Promise<Outcome> {
  try {
    const id = await withTenant(
      pool,
      tenant,
      async (c) =>
        (
          await c.query<{ id: string }>(
            `INSERT INTO app.asset_group (office_id, company_id, name, kind, asset_account_id,
               depreciation_account_id, expense_account_id, tax_category, useful_life_months)
             VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9) RETURNING id`,
            [
              tenant.officeId,
              tenant.companyId,
              input.name.trim(),
              input.kind,
              input.assetAccountId,
              input.depreciationAccountId,
              input.expenseAccountId,
              input.taxCategory,
              input.usefulLifeMonths,
            ],
          )
        ).rows[0]?.id ?? '',
    );
    return { ok: true, id };
  } catch (e) {
    return mapError(e);
  }
}

/** Changes a group. Assets already registered keep their own values (step 3). */
export async function updateAssetGroup(
  pool: Pool,
  tenant: ReportTenant,
  id: string,
  input: AssetGroupInput & { isActive: boolean },
): Promise<Outcome> {
  try {
    const n = await withTenant(
      pool,
      tenant,
      async (c) =>
        (
          await c.query(
            `UPDATE app.asset_group SET name = $2, kind = $3, asset_account_id = $4,
               depreciation_account_id = $5, expense_account_id = $6, tax_category = $7,
               useful_life_months = $8, is_active = $9
             WHERE id = $1`,
            [
              id,
              input.name.trim(),
              input.kind,
              input.assetAccountId,
              input.depreciationAccountId,
              input.expenseAccountId,
              input.taxCategory,
              input.usefulLifeMonths,
              input.isActive,
            ],
          )
        ).rowCount ?? 0,
    );
    return n === 1 ? { ok: true, id } : { ok: false, error: 'Групата не е намерена.' };
  } catch (e) {
    return mapError(e);
  }
}

export type AssetSettings = {
  materialityThreshold: string | null;
  taxStart: TaxStart | null;
  disposalAccountId: string | null;
};

export async function assetSettings(pool: Pool, tenant: ReportTenant): Promise<AssetSettings> {
  return withTenant(pool, tenant, async (c) => {
    const r = await c.query<{
      materiality_threshold: string | null;
      tax_start: TaxStart | null;
      disposal_account_id: string | null;
    }>(`SELECT materiality_threshold::text, tax_start, disposal_account_id FROM app.asset_setting`);
    const s = r.rows[0];
    return {
      materialityThreshold: s?.materiality_threshold ?? null,
      taxStart: s?.tax_start ?? null,
      disposalAccountId: s?.disposal_account_id ?? null,
    };
  });
}

export async function saveAssetSettings(
  pool: Pool,
  tenant: ReportTenant,
  input: AssetSettings,
): Promise<{ ok: true } | { ok: false; error: string }> {
  if (input.materialityThreshold !== null) {
    const t = new Decimal(input.materialityThreshold);
    if (!t.gt(0)) return { ok: false, error: 'Прагът на същественост трябва да е положителен.' };
    // numeric(19, 2) would round silently: refuse instead (rounding only in rounding.ts).
    if (t.decimalPlaces() > 2)
      return { ok: false, error: 'Прагът е с най-много два знака след запетаята.' };
  }
  try {
    await withTenant(pool, tenant, (c) =>
      c.query(
        `INSERT INTO app.asset_setting (office_id, company_id, materiality_threshold, tax_start, disposal_account_id)
         VALUES ($1, $2, $3, $4, $5)
         ON CONFLICT (company_id) DO UPDATE SET materiality_threshold = EXCLUDED.materiality_threshold,
           tax_start = EXCLUDED.tax_start, disposal_account_id = EXCLUDED.disposal_account_id`,
        [
          tenant.officeId,
          tenant.companyId,
          input.materialityThreshold,
          input.taxStart,
          input.disposalAccountId,
        ],
      ),
    );
    return { ok: true };
  } catch (e) {
    return mapError(e);
  }
}
