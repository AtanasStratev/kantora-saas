'use server';
import {
  createAssetGroup,
  createFixedAsset,
  postDepreciation,
  reverseDepreciation,
  saveAssetSettings,
  updateAssetGroup,
  updateFixedAsset,
} from '@kantora/db';
import { parseAmount, TAX_CATEGORIES } from '@kantora/domain';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';

type Result = { error?: undefined } | { error: string };

const optInt = (min: number, max: number, msg: string) =>
  z
    .string()
    .trim()
    .transform((v, ctx) => {
      if (v === '') return null;
      if (!/^\d+$/.test(v) || Number(v) < min || Number(v) > max) {
        ctx.addIssue({ code: 'custom', message: msg });
        return z.NEVER;
      }
      return Number(v);
    });

const GroupInput = z.object({
  name: z.string().trim().min(1, 'Въведете наименование.').max(100),
  kind: z.enum(['tangible', 'intangible']),
  assetAccountId: z.uuid('Изберете сметка на актива.'),
  depreciationAccountId: z.uuid('Изберете сметка на амортизацията.'),
  expenseAccountId: z.uuid('Изберете сметка на разхода.'),
  taxCategory: z
    .union([z.literal(''), z.enum(TAX_CATEGORIES.map(String) as [string, ...string[]])])
    .transform((v) => (v === '' ? null : (Number(v) as (typeof TAX_CATEGORIES)[number]))),
  // Entered in years, kept in months (СС 4 allows any period; 1 to 100 years).
  usefulLifeYears: optInt(1, 100, 'Полезният живот е цяло число години между 1 и 100.'),
});

export type AssetGroupForm = z.input<typeof GroupInput>;

function parse(input: AssetGroupForm) {
  const p = GroupInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' } as const;
  const { usefulLifeYears, ...rest } = p.data;
  return {
    data: { ...rest, usefulLifeMonths: usefulLifeYears === null ? null : usefulLifeYears * 12 },
  };
}

/** A group of similar assets and its accounts (owner and chief accountant). */
export async function addAssetGroup(input: AssetGroupForm): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = parse(input);
  if ('error' in p) return { error: p.error };
  const r = await createAssetGroup(appPool, scope.tenant, p.data);
  return r.ok ? {} : { error: r.error };
}

export async function editAssetGroup(
  id: string,
  input: AssetGroupForm & { isActive: boolean },
): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Групата не е намерена.' };
  const p = parse(input);
  if ('error' in p) return { error: p.error };
  const r = await updateAssetGroup(appPool, scope.tenant, id, {
    ...p.data,
    isActive: input.isActive === true,
  });
  return r.ok ? {} : { error: r.error };
}

const SettingsInput = z.object({
  materialityThreshold: z
    .string()
    .trim()
    .transform((v) => v.replace(/\s/g, '').replace(',', '.'))
    .refine((v) => v === '' || /^\d{1,15}(\.\d{1,2})?$/.test(v), {
      message: 'Прагът е сума с най-много два знака след запетаята.',
    })
    .transform((v) => (v === '' ? null : v)),
  taxStart: z
    .union([z.literal(''), z.enum(['same_month', 'next_month'])])
    .transform((v) => (v === '' ? null : v)),
  disposalAccountId: z.union([z.uuid(), z.literal('')]).transform((v) => v || null),
});

/** The company's asset policy (ЗКПО чл. 50–51, 58; СС 16, т. 11). */
export async function saveAssetPolicy(input: z.input<typeof SettingsInput>): Promise<Result> {
  const scope = await companyScope('company.edit');
  if ('error' in scope) return { error: scope.error };
  const p = SettingsInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await saveAssetSettings(appPool, scope.tenant, p.data);
  return r.ok ? {} : { error: r.error };
}

const AssetInput = z.object({
  inventoryNo: z.string().trim().min(1, 'Въведете инвентарен номер.').max(30),
  name: z.string().trim().min(1, 'Въведете наименование.').max(200),
  groupId: z.uuid('Изберете група.'),
  acquisitionDate: z.iso.date('Въведете дата на придобиване.'),
  putInUseDate: z.union([z.iso.date(), z.literal('')]).transform((v) => v || null),
  cost: z.string().max(30),
  residualValue: z.string().max(30),
  usefulLifeMonths: optInt(1, 1200, 'Полезният живот е цяло число месеци между 1 и 1200.'),
  taxCategory: z
    .union([z.literal(''), z.enum(TAX_CATEGORIES.map(String) as [string, ...string[]])])
    .transform((v) => (v === '' ? null : (Number(v) as (typeof TAX_CATEGORIES)[number]))),
  taxBasis: z.enum(['standard', 'initial_investment', 'listed_software', 'electric_car']),
  taxRate: z.string().max(20),
  document: z
    .string()
    .trim()
    .max(200)
    .transform((v) => v || null),
  counterpartyId: z.union([z.uuid(), z.literal('')]).transform((v) => v || null),
});

export type FixedAssetForm = z.input<typeof AssetInput>;

function parseAsset(input: FixedAssetForm) {
  const p = AssetInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' } as const;
  const cost = parseAmount(p.data.cost);
  if (!cost.ok) return { error: `Отчетна стойност: ${cost.error}` } as const;
  const residual = p.data.residualValue.trim() === '' ? null : parseAmount(p.data.residualValue);
  if (residual && !residual.ok) return { error: `Остатъчна стойност: ${residual.error}` } as const;
  if (p.data.usefulLifeMonths === null) return { error: 'Въведете полезния живот.' } as const;
  const rate = p.data.taxRate.trim() === '' ? null : parseAmount(p.data.taxRate, 4);
  if (rate && !rate.ok) return { error: `Данъчна норма: ${rate.error}` } as const;
  if (p.data.taxCategory === null && (rate || p.data.taxBasis !== 'standard')) {
    return { error: 'Норма и основание има само активът с данъчна категория.' } as const;
  }
  if (p.data.taxCategory === 6 && !rate) {
    return {
      error: 'За категория VI въведете нормата: 100 / години на правното ограничение.',
    } as const;
  }
  return {
    data: {
      ...p.data,
      cost: cost.value,
      residualValue: residual?.ok ? residual.value : '0',
      usefulLifeMonths: p.data.usefulLifeMonths,
      taxRate: rate?.ok ? rate.value : null,
    },
  };
}

/** Registers an asset (those who post: ADR-0031). */
export async function addFixedAsset(input: FixedAssetForm): Promise<Result & { id?: string }> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = parseAsset(input);
  if ('error' in p) return { error: p.error };
  const r = await createFixedAsset(appPool, scope.tenant, p.data);
  return r.ok ? { id: r.id } : { error: r.error };
}

export async function editFixedAsset(id: string, input: FixedAssetForm): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Активът не е намерен.' };
  const p = parseAsset(input);
  if ('error' in p) return { error: p.error };
  const r = await updateFixedAsset(appPool, scope.tenant, id, p.data);
  return r.ok ? {} : { error: r.error };
}

/** Accrues the month's depreciation: one entry by groups (ADR-0033). */
export async function accrueDepreciation(
  periodId: string,
): Promise<Result & { entryId?: string; number?: number }> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(periodId).success) return { error: 'Периодът не е намерен.' };
  const r = await postDepreciation(appPool, scope.tenant, periodId);
  return r.ok ? { entryId: r.entryId, number: r.number } : { error: r.error };
}

/** Undoes an accrual by reversing its entry (the latest month first). */
export async function undoDepreciation(runId: string): Promise<Result & { number?: number }> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(runId).success) return { error: 'Начисляването не е намерено.' };
  const r = await reverseDepreciation(appPool, scope.tenant, runId);
  return r.ok ? { number: r.number } : { error: r.error };
}
