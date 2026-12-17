'use server';
import {
  addOpeningLoss,
  addTaxAdjustment,
  postCorporateTax,
  removeOpeningLoss,
  removeTaxAdjustment,
  revokeCorporateTax,
} from '@kantora/db';
import { parseAmount } from '@kantora/domain';
import Decimal from 'decimal.js';
import { z } from 'zod';
import { companyScope } from '@/lib/company-scope';
import { appPool } from '@/lib/db';

/** Корпоративен данък (ADR-0039). RLS checks the same rights again in the database. */
type Result<T = object> = ({ error?: undefined } & T) | { error: string };

function positive(raw: string, what: string): { value: string } | { error: string } {
  const p = parseAmount(raw);
  if (!p.ok) return { error: `${what}: ${p.error}` };
  if (!new Decimal(p.value).gt(0)) return { error: `${what}: сумата трябва да е положителна.` };
  return { value: p.value };
}

const AdjustmentInput = z.object({
  direction: z.enum(['increase', 'decrease']),
  difference: z.enum(['permanent', 'temporary', 'other']),
  amount: z.string(),
  legalBasis: z
    .string()
    .trim()
    .min(1, 'Въведете основанието, например „ЗКПО, чл. 26, т. 1“.')
    .max(200),
  description: z.string().trim().max(500),
});
export type TaxAdjustmentForm = z.input<typeof AdjustmentInput>;

export async function addAdjustment(input: TaxAdjustmentForm): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (Alt+P).' };
  const p = AdjustmentInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const amount = positive(p.data.amount, 'Сума');
  if ('error' in amount) return amount;
  const r = await addTaxAdjustment(appPool, scope.tenant, scope.period.id, {
    ...p.data,
    amount: amount.value,
  });
  return r.ok ? {} : { error: r.error };
}

export async function removeAdjustment(id: string): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалиден ред.' };
  const r = await removeTaxAdjustment(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.error };
}

const LossInput = z.object({
  year: z
    .string()
    .trim()
    .regex(/^\d{4}$/, 'Годината е с четири цифри.')
    .transform(Number)
    .pipe(z.number().int().min(2000).max(2100)),
  amount: z.string(),
  usedBefore: z.string(),
  note: z.string().trim().max(500),
});
export type OpeningLossForm = z.input<typeof LossInput>;

export async function addLoss(input: OpeningLossForm): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  const p = LossInput.safeParse(input);
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const amount = positive(p.data.amount, 'Загуба');
  if ('error' in amount) return amount;
  let used = '0';
  if (p.data.usedBefore.trim() !== '') {
    const u = parseAmount(p.data.usedBefore);
    if (!u.ok) return { error: `Приспаднато досега: ${u.error}` };
    if (new Decimal(u.value).isNegative() || new Decimal(u.value).gt(amount.value)) {
      return { error: 'Приспаднатото досега е между нула и размера на загубата.' };
    }
    used = u.value;
  }
  const r = await addOpeningLoss(appPool, scope.tenant, {
    year: p.data.year,
    amount: amount.value,
    usedBefore: used,
    note: p.data.note,
  });
  return r.ok ? {} : { error: r.error };
}

export async function removeLoss(id: string): Promise<Result> {
  const scope = await companyScope('accounting.post');
  if ('error' in scope) return { error: scope.error };
  if (!z.uuid().safeParse(id).success) return { error: 'Невалиден ред.' };
  const r = await removeOpeningLoss(appPool, scope.tenant, id);
  return r.ok ? {} : { error: r.error };
}

export async function postTax(
  expenseAccountId: string,
  payableAccountId: string,
): Promise<Result<{ number: number | null }>> {
  const scope = await companyScope('period.lock');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (Alt+P).' };
  const p = z
    .object({ e: z.union([z.literal(''), z.uuid()]), p: z.union([z.literal(''), z.uuid()]) })
    .safeParse({ e: expenseAccountId, p: payableAccountId });
  if (!p.success) return { error: p.error.issues[0]?.message ?? 'Невалидни данни.' };
  const r = await postCorporateTax(appPool, scope.tenant, scope.period.id, {
    expenseAccountId: p.data.e || null,
    payableAccountId: p.data.p || null,
  });
  return r.ok ? { number: r.number } : { error: r.error };
}

export async function revokeTax(): Promise<Result> {
  const scope = await companyScope('period.lock');
  if ('error' in scope) return { error: scope.error };
  if (!scope.period) return { error: 'Изберете период (Alt+P).' };
  const r = await revokeCorporateTax(appPool, scope.tenant, scope.period.id);
  return r.ok ? {} : { error: r.error };
}
