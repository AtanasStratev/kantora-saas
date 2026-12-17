'use server';
import {
  addAssetChange,
  createAssetGroup,
  disposalPreview,
  disposeAsset,
  importFixedAssets,
  undoDisposal,
  type AssetImportResult,
  type DisposalPreview,
  createFixedAsset,
  postDepreciation,
  removeAssetChange,
  reverseDepreciation,
  saveAssetSettings,
  updateAssetGroup,
  updateFixedAsset,
  type ChangeInput,
} from '@kantora/db';
import { parseAmount, parseAssetWorkbook, TAX_CATEGORIES } from '@kantora/domain';
import { createHash } from 'node:crypto';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';
import { MAX_UPLOAD_BYTES, readXlsx, XlsxError } from '@/lib/import/xlsx-read';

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

const optMonths = optInt(1, 1200, 'Полезният живот е цяло число месеци между 1 и 1200.');
const ChangeForm = z.object({
  kind: z.enum(['improvement', 'revision', 'suspend', 'resume', 'tax_rate']),
  date: z.string().trim(),
  year: z.string().trim(),
  amount: z.string().trim().max(40),
  usefulLifeMonths: optMonths,
  residualValue: z.string().trim().max(40),
  taxRate: z.string().trim().max(20),
  document: z.string().trim().max(200),
});
export type AssetChangeForm = z.input<typeof ChangeForm>;

/** Records a change of an asset (those who post: ADR-0034). */
export async function addChange(assetId: string, input: AssetChangeForm): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(assetId).success) return { error: 'Активът не е намерен.' };
  const p = ChangeForm.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const f = p.data;
  const document = f.document === '' ? null : f.document;
  let change: ChangeInput;
  if (f.kind === 'tax_rate') {
    if (!/^\d{4}$/.test(f.year)) return { error: 'Въведете година, напр. 2027.' };
    const rate = parseAmount(f.taxRate, 4);
    if (!rate.ok) return { error: `Данъчна норма: ${rate.error}` };
    change = { kind: 'tax_rate', year: Number(f.year), taxRate: rate.value, document };
  } else {
    if (!z.iso.date().safeParse(f.date).success) return { error: 'Въведете дата на промяната.' };
    if (f.kind === 'improvement') {
      const amount = parseAmount(f.amount, 2);
      if (!amount.ok) return { error: `Сума: ${amount.error}` };
      if (!new Decimal(amount.value).gt(0)) return { error: 'Сумата трябва да е положителна.' };
      change = {
        kind: 'improvement',
        date: f.date,
        amount: amount.value,
        usefulLifeMonths: f.usefulLifeMonths,
        document,
      };
    } else if (f.kind === 'revision') {
      const residual = f.residualValue === '' ? null : parseAmount(f.residualValue, 2);
      if (residual && !residual.ok) return { error: `Остатъчна стойност: ${residual.error}` };
      if (f.usefulLifeMonths === null && !residual) {
        return { error: 'Въведете нов полезен живот или нова остатъчна стойност.' };
      }
      change = {
        kind: 'revision',
        date: f.date,
        usefulLifeMonths: f.usefulLifeMonths,
        residualValue: residual?.ok ? residual.value : null,
        document,
      };
    } else {
      change = { kind: f.kind, date: f.date, document };
    }
  }
  const r = await addAssetChange(appPool, scope.tenant, assetId, change);
  return r.ok ? {} : { error: r.error };
}

/** Removes a change entered by mistake (while nothing was accrued after it). */
export async function removeChange(id: string): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Промяната не е намерена.' };
  const r = await removeAssetChange(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.error };
}

const DisposalForm = z.object({
  kind: z.enum(['sale', 'scrap', 'shortage']),
  date: z.iso.date('Въведете дата на отписване.'),
  accountId: z.union([z.uuid(), z.literal('')]).transform((v) => v || null),
  document: z.string().trim().max(200),
});
export type AssetDisposalForm = z.input<typeof DisposalForm>;

/** What a disposal on the date would post (shown before it is confirmed). */
export async function previewDisposal(
  assetId: string,
  kind: string,
  date: string,
): Promise<DisposalPreview> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { ok: false, error: scope.error };
  const p = DisposalForm.pick({ kind: true, date: true }).safeParse({ kind, date });
  if (!z.uuid().safeParse(assetId).success || !p.success) {
    return { ok: false, error: 'Въведете дата на отписване.' };
  }
  return disposalPreview(appPool, scope.tenant, assetId, p.data.kind, p.data.date);
}

/** Writes an asset off with one posted entry (those who post: ADR-0035). */
export async function disposeOfAsset(
  assetId: string,
  input: AssetDisposalForm,
): Promise<Result & { number?: number }> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(assetId).success) return { error: 'Активът не е намерен.' };
  const p = DisposalForm.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await disposeAsset(appPool, scope.tenant, assetId, {
    ...p.data,
    document: p.data.document === '' ? null : p.data.document,
  });
  return r.ok ? { number: r.number } : { error: r.error };
}

/** Undoes a disposal by reversing its entry. */
export async function undoAssetDisposal(id: string): Promise<Result & { number?: number }> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Отписването не е намерено.' };
  const r = await undoDisposal(appPool, scope.tenant, id);
  return r.ok ? { number: r.number } : { error: r.error };
}

export type AssetImportResponse = { error: string } | (AssetImportResult & { sha256: string });

/**
 * Checks (preview) or imports the assets of a template file (ADR-0036). The import is
 * accepted only for the very file that was checked (same SHA-256) and the same date.
 */
export async function importAssets(form: FormData): Promise<AssetImportResponse> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const file = form.get('file');
  if (!(file instanceof File) || file.size === 0) return { error: 'Изберете файл .xlsx.' };
  if (file.size > MAX_UPLOAD_BYTES) return { error: 'Файлът е по-голям от 10 MB.' };
  const opts = z
    .object({
      commit: z.enum(['0', '1']),
      expectedSha256: z
        .string()
        .regex(/^[0-9a-f]{64}$/)
        .or(z.literal('')),
      openingDate: z.iso.date('Изберете датата на вноса.'),
    })
    .safeParse({
      commit: form.get('commit'),
      expectedSha256: form.get('expectedSha256') ?? '',
      openingDate: form.get('openingDate'),
    });
  if (!opts.success) return { error: opts.error.issues[0]?.message ?? 'Невалидна заявка.' };
  const bytes = new Uint8Array(await file.arrayBuffer());
  const sha256 = createHash('sha256').update(bytes).update(opts.data.openingDate).digest('hex');
  const commit = opts.data.commit === '1';
  if (commit && sha256 !== opts.data.expectedSha256) {
    return { error: 'Файлът или датата са различни от проверените. Проверете отново.' };
  }
  let parsed;
  try {
    const wb = readXlsx(bytes);
    parsed = parseAssetWorkbook(wb.sheets, { date1904: wb.date1904 });
  } catch (err) {
    if (err instanceof XlsxError) return { error: err.message };
    throw err;
  }
  if (parsed.issues.length > 0) {
    return {
      ok: false,
      issues: parsed.issues,
      summary: { assets: parsed.assets.length, totals: [] },
      sha256,
    };
  }
  const r = await importFixedAssets(appPool, scope.tenant, parsed.assets, {
    openingDate: opts.data.openingDate,
    commit,
  });
  return { ...r, sha256 };
}
